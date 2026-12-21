import type { Logger } from "effect";
import { Effect, Result } from "effect";
import type { CircuitBreaker } from "./composition/circuit-breaker";
import { createCircuitBreaker } from "./composition/circuit-breaker";
import { paginate } from "./composition/paginate";
import type {
  RunStreamEvent,
  SubscribeToRunOptions,
} from "./composition/subscribe";
import { subscribeToRunStreaming } from "./composition/subscribe";
import type { StraitClientConfigInput } from "./config";
import { getAuthorizationHeader, normalizeBaseUrl } from "./config";
import type { OperationInput } from "./domains/index";
import { domains, operations } from "./domains/index";
import type { StraitSdkError, ValidationError } from "./errors";
import type {
  HighLevelDomainMap,
  HighLevelFunctionMap,
  HighLevelOperationInput,
  HighLevelResultDomainMap,
  HighLevelResultFunctionMap,
} from "./high-level/generated";
import { buildHighLevelApi } from "./high-level/generated";
import type { GeneratedOperationId } from "./internal/contracts/_generated/contracts";
import { generatedOperations } from "./internal/contracts/_generated/contracts";
import { createDedupFetch } from "./internal/http/dedup";
import { streamSse } from "./internal/http/stream-fetch";
import type { OperationResponseBodyById } from "./internal/schema/_generated/schema";
import type {
  ListWorkersInput,
  ListWorkerTasksInput,
  Worker,
  WorkerDisconnectResponse,
  WorkerIdInput,
  WorkersListResponse,
  WorkersServicePromise,
  WorkerTasksListResponse,
} from "./operations";
import { WorkersServiceEffect } from "./operations";
import type { FetchLike } from "./runtime";
import { provideRuntime } from "./runtime";

/** Effect-returning operation callable. */
type EffectOperation = <ReqBody = unknown, RespBody = unknown>(
  input?: OperationInput<ReqBody, RespBody>
) => Effect.Effect<RespBody, StraitSdkError | ValidationError, never>;

/** Promise-returning operation callable. */
type PromiseOperation = <ReqBody = unknown, RespBody = unknown>(
  input?: OperationInput<ReqBody, RespBody>
) => Promise<RespBody>;

/** Effect surface for the WorkersService bound to a specific runtime. */
type WorkersServiceEffectBound = {
  readonly list: (
    input?: ListWorkersInput
  ) => Effect.Effect<WorkersListResponse, StraitSdkError, never>;
  readonly get: (
    input: WorkerIdInput
  ) => Effect.Effect<Worker, StraitSdkError, never>;
  readonly disconnect: (
    input: WorkerIdInput
  ) => Effect.Effect<WorkerDisconnectResponse, StraitSdkError, never>;
  readonly listTasks: (
    input: ListWorkerTasksInput
  ) => Effect.Effect<WorkerTasksListResponse, StraitSdkError, never>;
};

/** Low-level client surface exposing both Effect and Promise operations. */
type BaseClient = {
  readonly operations: Readonly<Record<string, EffectOperation>>;
  readonly operationsPromise: Readonly<
    Record<GeneratedOperationId, PromiseOperation>
  >;
  readonly domains: Readonly<Record<string, Record<string, EffectOperation>>>;
  readonly domainsPromise: Readonly<
    Record<string, Record<string, PromiseOperation>>
  >;
  /** Promise-flavoured WorkersService (orchestration-only). */
  readonly workers: WorkersServicePromise;
  /** Effect-flavoured WorkersService (orchestration-only). */
  readonly workersEffect: WorkersServiceEffectBound;
  readonly run: <A>(
    effect: Effect.Effect<A, StraitSdkError | ValidationError, never>
  ) => Promise<A>;
  /**
   * Exposes the resolved base URL for SSE/WebSocket connections. The auth
   * token is intentionally **not** exposed here — call
   * {@link StraitClient.getAuthHeaders} when you need to forward
   * authentication to a side-channel transport.
   */
  readonly config: {
    readonly baseUrl: string;
  };
  /**
   * Returns the HTTP headers required to authenticate against the Strait
   * API. Use this when wiring up an SSE/WebSocket connection that the
   * SDK doesn't open directly. The returned object is a fresh copy on
   * every call so callers can safely mutate it.
   */
  readonly getAuthHeaders: () => Record<string, string>;
  /**
   * Subscribes to a run's event stream, SSE-first with polling backfill.
   *
   * Prefers the server's live SSE stream for low latency and falls back to
   * cursor-based polling to backfill events written before the stream
   * attached and to cover reconnects (the server caps connections and has no
   * `Last-Event-ID` resume). Yields events in order, de-duplicated by id, and
   * terminates when the run reaches a terminal status.
   */
  readonly subscribeToRun: (
    runID: string,
    options?: SubscribeToRunOptions
  ) => AsyncGenerator<RunStreamEvent>;
};

type HighLevelApiSurface = HighLevelFunctionMap &
  HighLevelDomainMap &
  HighLevelResultFunctionMap &
  HighLevelResultDomainMap & {
    readonly functions: HighLevelFunctionMap;
    readonly namespaces: HighLevelDomainMap & HighLevelResultDomainMap;
    readonly resultFunctions: HighLevelResultFunctionMap;
    readonly resultNamespaces: HighLevelResultDomainMap;
  };

/**
 * Fully bound SDK client combining low-level Effect/Promise operations and
 * generated high-level Promise/Result helpers.
 */
export type StraitClient = BaseClient & HighLevelApiSurface;

export type MockOperationHandler<TOperationId extends GeneratedOperationId> = (
  input: HighLevelOperationInput<TOperationId>
) =>
  | OperationResponseBodyById[TOperationId]
  | Promise<OperationResponseBodyById[TOperationId]>;

export type MockOperationHandlers = Partial<{
  readonly [TOperationId in GeneratedOperationId]: MockOperationHandler<TOperationId>;
}>;

export type MockOperationCall = {
  readonly operationId: GeneratedOperationId;
  readonly input: unknown;
};

export type MockClientController = {
  readonly calls: readonly MockOperationCall[];
  clear: () => void;
  getCalls: <TOperationId extends GeneratedOperationId>(
    operationId: TOperationId
  ) => readonly Readonly<{
    readonly operationId: TOperationId;
    readonly input: HighLevelOperationInput<TOperationId>;
  }>[];
};

export type CreateMockClientOptions = {
  readonly handlers?: MockOperationHandlers | undefined;
  readonly onUnhandledOperation?: <TOperationId extends GeneratedOperationId>(
    operationId: TOperationId,
    input: HighLevelOperationInput<TOperationId>
  ) =>
    | OperationResponseBodyById[TOperationId]
    | Promise<OperationResponseBodyById[TOperationId]>;
};

export type MockStraitClient = StraitClient & {
  readonly mock: MockClientController;
};

const runPromiseUnwrapped = <A, E>(
  effect: Effect.Effect<A, E, never>
): Promise<A> =>
  Effect.runPromise(Effect.result(effect)).then((result) => {
    if (Result.isFailure(result)) {
      return Promise.reject(result.failure);
    }

    return result.success;
  });

const buildHighLevelSurface = (highLevelApi: {
  readonly functions: HighLevelFunctionMap;
  readonly domains: HighLevelDomainMap;
  readonly resultFunctions: HighLevelResultFunctionMap;
  readonly resultDomains: HighLevelResultDomainMap;
}): HighLevelApiSurface => {
  const mergedNamespaces = Object.fromEntries(
    Object.keys({ ...highLevelApi.domains, ...highLevelApi.resultDomains }).map(
      (domainName) => [
        domainName,
        {
          ...(highLevelApi.domains as Record<string, Record<string, unknown>>)[
            domainName
          ],
          ...(
            highLevelApi.resultDomains as Record<
              string,
              Record<string, unknown>
            >
          )[domainName],
        },
      ]
    )
  ) as HighLevelDomainMap & HighLevelResultDomainMap;

  return {
    ...highLevelApi.functions,
    ...mergedNamespaces,
    ...highLevelApi.resultFunctions,
    functions: highLevelApi.functions,
    namespaces: mergedNamespaces,
    resultFunctions: highLevelApi.resultFunctions,
    resultNamespaces: highLevelApi.resultDomains,
  } as HighLevelApiSurface;
};

const bindEffectOperations = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): Readonly<Record<string, EffectOperation>> =>
  Object.fromEntries(
    Object.entries(operations).map(([key, operation]) => [
      key,
      <ReqBody = unknown, RespBody = unknown>(
        operationInput?: OperationInput<ReqBody, RespBody>
      ) =>
        provideRuntime(operation<ReqBody, RespBody>(operationInput), input, {
          fetch: fetchImpl,
          logger,
          circuitBreaker,
        }),
    ])
  ) as Readonly<Record<string, EffectOperation>>;

const bindPromiseOperations = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): Readonly<Record<GeneratedOperationId, PromiseOperation>> =>
  Object.fromEntries(
    Object.entries(operations).map(([key, operation]) => [
      key,
      <ReqBody = unknown, RespBody = unknown>(
        operationInput?: OperationInput<ReqBody, RespBody>
      ) =>
        runPromiseUnwrapped(
          provideRuntime(operation<ReqBody, RespBody>(operationInput), input, {
            fetch: fetchImpl,
            logger,
            circuitBreaker,
          })
        ),
    ])
  ) as Readonly<Record<GeneratedOperationId, PromiseOperation>>;

const bindWorkersEffect = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): WorkersServiceEffectBound => ({
  list: (workersInput) =>
    provideRuntime(WorkersServiceEffect.list(workersInput), input, {
      fetch: fetchImpl,
      logger,
      circuitBreaker,
    }),
  get: (workersInput) =>
    provideRuntime(WorkersServiceEffect.get(workersInput), input, {
      fetch: fetchImpl,
      logger,
      circuitBreaker,
    }),
  disconnect: (workersInput) =>
    provideRuntime(WorkersServiceEffect.disconnect(workersInput), input, {
      fetch: fetchImpl,
      logger,
      circuitBreaker,
    }),
  listTasks: (workersInput) =>
    provideRuntime(WorkersServiceEffect.listTasks(workersInput), input, {
      fetch: fetchImpl,
      logger,
      circuitBreaker,
    }),
});

const bindWorkersPromise = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): WorkersServicePromise => ({
  list: (workersInput) =>
    runPromiseUnwrapped(
      provideRuntime(WorkersServiceEffect.list(workersInput), input, {
        fetch: fetchImpl,
        logger,
        circuitBreaker,
      })
    ),
  listAll: (workersInput) =>
    paginate<Worker>((query) =>
      runPromiseUnwrapped(
        provideRuntime(
          WorkersServiceEffect.list({ ...workersInput, ...query }),
          input,
          { fetch: fetchImpl, logger, circuitBreaker }
        )
      )
    ),
  get: (workersInput) =>
    runPromiseUnwrapped(
      provideRuntime(WorkersServiceEffect.get(workersInput), input, {
        fetch: fetchImpl,
        logger,
        circuitBreaker,
      })
    ),
  disconnect: (workersInput) =>
    runPromiseUnwrapped(
      provideRuntime(WorkersServiceEffect.disconnect(workersInput), input, {
        fetch: fetchImpl,
        logger,
        circuitBreaker,
      })
    ),
  listTasks: (workersInput) =>
    runPromiseUnwrapped(
      provideRuntime(WorkersServiceEffect.listTasks(workersInput), input, {
        fetch: fetchImpl,
        logger,
        circuitBreaker,
      })
    ),
});

const bindEffectDomains = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): Readonly<Record<string, Record<string, EffectOperation>>> =>
  Object.fromEntries(
    Object.entries(domains).map(([domainName, operationGroup]) => [
      domainName,
      Object.fromEntries(
        Object.entries(operationGroup).map(([operationName, operation]) => [
          operationName,
          <ReqBody = unknown, RespBody = unknown>(
            operationInput?: OperationInput<ReqBody, RespBody>
          ) =>
            provideRuntime(
              operation<ReqBody, RespBody>(operationInput),
              input,
              {
                fetch: fetchImpl,
                logger,
                circuitBreaker,
              }
            ),
        ])
      ),
    ])
  ) as Readonly<Record<string, Record<string, EffectOperation>>>;

const bindPromiseDomains = (
  input: StraitClientConfigInput,
  fetchImpl?: FetchLike,
  logger?: Logger.Logger<unknown, unknown>,
  circuitBreaker?: CircuitBreaker
): Readonly<Record<string, Record<string, PromiseOperation>>> =>
  Object.fromEntries(
    Object.entries(domains).map(([domainName, operationGroup]) => [
      domainName,
      Object.fromEntries(
        Object.entries(operationGroup).map(([operationName, operation]) => [
          operationName,
          <ReqBody = unknown, RespBody = unknown>(
            operationInput?: OperationInput<ReqBody, RespBody>
          ) =>
            runPromiseUnwrapped(
              provideRuntime(
                operation<ReqBody, RespBody>(operationInput),
                input,
                {
                  fetch: fetchImpl,
                  logger,
                  circuitBreaker,
                }
              )
            ),
        ])
      ),
    ])
  ) as Readonly<Record<string, Record<string, PromiseOperation>>>;

/**
 * Middleware hooks for request/response interception.
 *
 * @example
 * ```ts
 * const client = createClient(config, {
 *   middleware: [{
 *     onRequest: ({ method, url }) => console.log(`→ ${method} ${url}`),
 *     onResponse: ({ status, durationMs }) => console.log(`← ${status} (${durationMs}ms)`),
 *     onError: ({ error }) => Sentry.captureException(error),
 *   }],
 * });
 * ```
 */
/** Context passed to request-phase middleware hooks. */
export type MiddlewareRequestContext = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: unknown | undefined;
};

/** Context passed to response-phase middleware hooks. */
export type MiddlewareResponseContext = {
  readonly method: string;
  readonly url: string;
  readonly status: number;
  readonly durationMs: number;
  readonly headers: Readonly<Record<string, string>>;
};

/** Context passed to error-phase middleware hooks. */
export type MiddlewareErrorContext = {
  readonly method: string;
  readonly url: string;
  readonly error: unknown;
};

/** Return type for `transformRequest` -- override headers and/or body. */
export type TransformRequestResult = {
  readonly headers?: Record<string, string> | undefined;
  readonly body?: unknown | undefined;
};

export type Middleware = {
  /** Called before each request. Use for logging or telemetry. */
  readonly onRequest?:
    | ((ctx: MiddlewareRequestContext) => void | Promise<void>)
    | undefined;
  /** Called after each successful response. Includes response headers. */
  readonly onResponse?: (
    ctx: MiddlewareResponseContext
  ) => void | Promise<void>;
  /** Called when the fetch transport itself throws. */
  readonly onError?:
    | ((ctx: MiddlewareErrorContext) => void | Promise<void>)
    | undefined;
  /**
   * Called before the request is sent. Can modify headers and body.
   * Return an object with `headers` and/or `body` to override, or
   * return void/undefined to leave the request unchanged.
   */
  readonly transformRequest?: (
    ctx: MiddlewareRequestContext
  ) =>
    | undefined
    | TransformRequestResult
    | Promise<undefined | TransformRequestResult>;
  /**
   * Called after a response is received. Can replace the response object.
   * Return a `Response` to override, or void to keep the original.
   */
  readonly transformResponse?: (
    ctx: MiddlewareResponseContext & { readonly response: Response }
  ) => undefined | Response | Promise<undefined | Response>;
};

/**
 * Creates a Strait SDK client bound to a runtime configuration object.
 *
 * The returned client includes:
 * - low-level `operations` and `domains` Effect APIs
 * - low-level `operationsPromise` and `domainsPromise` Promise APIs
 * - generated top-level functions (for example `client.createJob(...)`)
 * - generated namespaced helpers (for example `client.jobs.create(...)`)
 * - Result variants for non-GET operations
 *
 * @param input - SDK configuration with `baseUrl`, `auth` (bearer, apiKey, or runToken),
 *   optional `defaultHeaders`, and optional `timeoutMs`.
 * @param options - Optional overrides including a custom `fetch` implementation and
 *   request/response `middleware` hooks.
 * @returns A fully-bound {@link StraitClient} with typed operations.
 *
 * @example
 * ```ts
 * const client = createClient({
 *   baseUrl: "https://api.strait.io",
 *   auth: { type: "bearer", token: process.env.STRAIT_API_KEY! },
 *   timeoutMs: 30_000,
 * });
 *
 * const job = await client.createJob({ body: { ... } });
 * ```
 */
const wrapFetchWithMiddleware = (
  fetchImpl: FetchLike,
  middleware: readonly Middleware[]
): FetchLike => {
  if (middleware.length === 0) {
    return fetchImpl;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: middleware pipeline executes hooks sequentially by design
  return async (url, init) => {
    const method = init?.method ?? "GET";
    const urlStr = String(url);
    let headers = { ...((init?.headers ?? {}) as Record<string, string>) };
    let body = init?.body
      ? (JSON.parse(init.body as string) as unknown)
      : undefined;

    // transformRequest hooks can modify headers/body
    for (const mw of middleware) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const result = await mw.transformRequest?.({
        method,
        url: urlStr,
        headers,
        body,
      });
      if (result) {
        if (result.headers) {
          headers = { ...headers, ...result.headers };
        }
        if (result.body !== undefined) {
          ({ body } = result);
        }
      }
    }

    for (const mw of middleware) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      await mw.onRequest?.({ method, url: urlStr, headers, body });
    }

    const finalInit: RequestInit = {
      ...init,
      headers,
      body: body === undefined ? (init?.body ?? null) : JSON.stringify(body),
    };

    const start = Date.now();
    let response: Response;

    try {
      response = await fetchImpl(url, finalInit);
    } catch (error) {
      for (const mw of middleware) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        await mw.onError?.({ method, url: urlStr, error });
      }
      throw error;
    }

    const durationMs = Date.now() - start;
    const responseHeaders = Object.fromEntries(response.headers.entries());

    // transformResponse hooks can replace the response
    for (const mw of middleware) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const replacement = await mw.transformResponse?.({
        method,
        url: urlStr,
        status: response.status,
        durationMs,
        headers: responseHeaders,
        response,
      });
      if (replacement instanceof Response) {
        response = replacement;
      }
    }

    for (const mw of middleware) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      await mw.onResponse?.({
        method,
        url: urlStr,
        status: response.status,
        durationMs,
        headers: responseHeaders,
      });
    }

    return response;
  };
};

export const createClient = (
  input: StraitClientConfigInput,
  options?: {
    readonly fetch?: FetchLike | undefined;
    readonly middleware?: readonly Middleware[] | undefined;
    readonly logger?: Logger.Logger<unknown, unknown> | undefined;
  }
): StraitClient => {
  const rawFetch = options?.fetch ?? globalThis.fetch;
  const dedupFetch = input.deduplicateGets
    ? createDedupFetch(rawFetch)
    : rawFetch;
  const fetchImpl = options?.middleware?.length
    ? wrapFetchWithMiddleware(dedupFetch, options.middleware)
    : dedupFetch;

  const sharedBreaker = input.circuitBreaker
    ? createCircuitBreaker(input.circuitBreaker)
    : undefined;

  const effectOperations = bindEffectOperations(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );
  const promiseOperations = bindPromiseOperations(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );

  const effectDomains = bindEffectDomains(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );
  const promiseDomains = bindPromiseDomains(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );
  const workersEffect = bindWorkersEffect(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );
  const workersPromise = bindWorkersPromise(
    input,
    fetchImpl,
    options?.logger,
    sharedBreaker
  );

  const highLevelApi = buildHighLevelApi(
    <TOperationId extends GeneratedOperationId>(
      operationId: TOperationId,
      operationInput: HighLevelOperationInput<TOperationId>
    ) =>
      promiseOperations[operationId](
        operationInput as OperationInput<unknown, unknown>
      ) as Promise<OperationResponseBodyById[TOperationId]>
  );
  const highLevelSurface = buildHighLevelSurface(highLevelApi);

  const baseUrl = normalizeBaseUrl(input.baseUrl ?? "");

  const getAuthHeaders = (): Record<string, string> => {
    if (!input.auth) {
      return {};
    }
    return { Authorization: getAuthorizationHeader(input.auth) };
  };

  const subscribeToRun = (
    runID: string,
    subscribeOptions?: SubscribeToRunOptions
  ): AsyncGenerator<RunStreamEvent> =>
    subscribeToRunStreaming(
      ({ runID: id, signal, eventTypes, level }) => {
        const url = new URL(
          `${baseUrl}/v1/runs/${encodeURIComponent(id)}/stream`
        );
        if (eventTypes?.length) {
          url.searchParams.set("type", eventTypes.join(","));
        }
        if (level) {
          url.searchParams.set("level", level);
        }
        return streamSse({
          url: url.toString(),
          headers: getAuthHeaders(),
          fetchImpl,
          signal,
          tracePropagation: input.tracePropagation,
        }) as AsyncIterable<RunStreamEvent>;
      },
      (eventsInput) =>
        // biome-ignore lint/suspicious/noUnnecessaryConditions: noUncheckedIndexedAccess makes this lookup optional
        (promiseDomains.runs?.listEventsByRunId?.(eventsInput) ??
          Promise.reject(
            new Error("runs.listEventsByRunId is unavailable")
          )) as Promise<{
          readonly data?: readonly RunStreamEvent[] | undefined;
          readonly items?: readonly RunStreamEvent[] | undefined;
          readonly next_cursor?: string | undefined;
          readonly nextCursor?: string | undefined;
        }>,
      (runInput) =>
        // biome-ignore lint/suspicious/noUnnecessaryConditions: noUncheckedIndexedAccess makes this lookup optional
        (promiseDomains.runs?.get?.(runInput) ??
          Promise.reject(new Error("runs.get is unavailable"))) as Promise<{
          readonly status?: string | undefined;
        }>,
      runID,
      subscribeOptions
    );

  return {
    operations: effectOperations,
    operationsPromise: promiseOperations,
    domains: effectDomains,
    domainsPromise: promiseDomains,
    workers: workersPromise,
    workersEffect,
    subscribeToRun,
    run: <A>(
      effect: Effect.Effect<A, StraitSdkError | ValidationError, never>
    ) => runPromiseUnwrapped(effect),
    config: {
      baseUrl,
    },
    getAuthHeaders,
    ...highLevelSurface,
  };
};

/**
 * Alias maintained for Promise-first client naming symmetry.
 */
export const createPromiseClient = createClient;

/**
 * Creates a fully typed mock Strait client backed by per-operation handlers.
 *
 * The returned client records every operation invocation in `client.mock.calls`
 * and exposes the same Promise, Effect, high-level, namespaced, and Result
 * helper surfaces as {@link createClient}.
 *
 * @example
 * ```ts
 * const client = createMockClient({
 *   handlers: {
 *     getHealth: () => ({ status: "ok" }),
 *     postV1Jobs: () => ({ id: "job_1" }),
 *   },
 * });
 *
 * await client.getHealth({});
 * expect(client.mock.getCalls("getHealth")).toHaveLength(1);
 * ```
 */
export const createMockClient = (
  options?: CreateMockClientOptions
): MockStraitClient => {
  const calls: MockOperationCall[] = [];

  const execute = async <TOperationId extends GeneratedOperationId>(
    operationId: TOperationId,
    input: HighLevelOperationInput<TOperationId>
  ): Promise<OperationResponseBodyById[TOperationId]> => {
    calls.push({ operationId, input });

    const handler = options?.handlers?.[operationId] as
      | MockOperationHandler<TOperationId>
      | undefined;

    if (handler) {
      return await handler(input);
    }

    if (options?.onUnhandledOperation) {
      return await options.onUnhandledOperation(operationId, input);
    }

    throw new Error(`No mock handler registered for operation: ${operationId}`);
  };

  const operationsPromise = Object.fromEntries(
    generatedOperations.map((operation) => [
      operation.id,
      (input?: unknown) =>
        execute(
          operation.id as GeneratedOperationId,
          (input ?? {}) as HighLevelOperationInput<GeneratedOperationId>
        ),
    ])
  ) as Readonly<Record<GeneratedOperationId, PromiseOperation>>;

  const operationsEffect = Object.fromEntries(
    generatedOperations.map((operation) => [
      operation.id,
      (input?: unknown) =>
        Effect.tryPromise({
          try: () =>
            execute(
              operation.id as GeneratedOperationId,
              (input ?? {}) as HighLevelOperationInput<GeneratedOperationId>
            ),
          catch: (cause) => cause as StraitSdkError | ValidationError,
        }),
    ])
  ) as Readonly<Record<string, EffectOperation>>;

  const domainsPromise = Object.fromEntries(
    Object.entries(domains).map(([domainName, operationGroup]) => [
      domainName,
      Object.fromEntries(
        Object.keys(operationGroup).map((operationName) => [
          operationName,
          (input?: unknown) =>
            operationsPromise[operationName as GeneratedOperationId](
              input as never
            ),
        ])
      ),
    ])
  ) as Readonly<Record<string, Record<string, PromiseOperation>>>;

  const domainsEffect = Object.fromEntries(
    Object.entries(domains).map(([domainName, operationGroup]) => [
      domainName,
      Object.fromEntries(
        Object.keys(operationGroup).map((operationName) => [
          operationName,
          (input?: unknown) =>
            (
              operationsEffect[operationName] as (
                input: never
              ) => ReturnType<(typeof operationsEffect)[string]>
            )(input as never),
        ])
      ),
    ])
  ) as Readonly<Record<string, Record<string, EffectOperation>>>;

  const highLevelSurface = buildHighLevelSurface(buildHighLevelApi(execute));

  const workersUnimplemented = (): never => {
    throw new Error(
      "createMockClient does not implement client.workers — pass a custom mock or use createClient with a fetch stub"
    );
  };
  const workersPromiseMock: WorkersServicePromise = {
    list: workersUnimplemented,
    listAll: workersUnimplemented,
    get: workersUnimplemented,
    disconnect: workersUnimplemented,
    listTasks: workersUnimplemented,
  };
  const workersEffectMock: WorkersServiceEffectBound = {
    list: workersUnimplemented,
    get: workersUnimplemented,
    disconnect: workersUnimplemented,
    listTasks: workersUnimplemented,
  };
  const subscribeUnimplemented = (): AsyncGenerator<RunStreamEvent> => {
    throw new Error(
      "createMockClient does not implement client.subscribeToRun — pass a custom mock or use createClient with a fetch stub"
    );
  };

  return {
    operations: operationsEffect,
    operationsPromise,
    domains: domainsEffect,
    domainsPromise,
    workers: workersPromiseMock,
    workersEffect: workersEffectMock,
    subscribeToRun: subscribeUnimplemented,
    run: <A>(
      effect: Effect.Effect<A, StraitSdkError | ValidationError, never>
    ) => runPromiseUnwrapped(effect),
    config: {
      baseUrl: "https://mock.strait.dev",
    },
    getAuthHeaders: () => ({ Authorization: "Bearer mock-token" }),
    mock: {
      get calls() {
        return calls;
      },
      clear: () => {
        calls.length = 0;
      },
      getCalls: <TOperationId extends GeneratedOperationId>(
        operationId: TOperationId
      ) =>
        calls.filter(
          (
            call
          ): call is Readonly<{
            readonly operationId: TOperationId;
            readonly input: HighLevelOperationInput<TOperationId>;
          }> => call.operationId === operationId
        ),
    },
    ...highLevelSurface,
  };
};
