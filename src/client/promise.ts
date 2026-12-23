/**
 * The Promise API of the client: the same domains and helpers as the Effect client, as plain async functions. This
 * is the edge where Effects run (docs/effect.md).
 *
 * @module
 */
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { AnyApp } from "../definition/app";
import type { AnyHandle, AnyTriggered, Calls } from "../trigger/calls";
import { makeApp, makeCalls, targetOf } from "../trigger/calls";
import type {
  JobTriggerOptions,
  RunHandle,
  TriggerManyOptions,
  TypedCalls,
} from "../trigger/types";
import { WorkflowError } from "../workflow/authoring/workflow-error";
import type { PromiseDomains } from "./_generated/domains";
import type { Operations, Run } from "./_generated/types";
import { callerOf } from "./caller";
import type { EffectClient } from "./client";
import { clientFromSettings } from "./client";
import { resolveSettings } from "./config";
import type { StraitError } from "./errors";
import { straitError } from "./errors";
import type { RunId } from "./ids";
import { iterate, runPromise, runSync } from "./run-promise";
import type {
  ClientOptions,
  Page,
  PagedInput,
  RunStreamMessage,
  WaitOptions,
} from "./types";

/**
 * A `fetch` function: the global one, or one of your own that sends a request and gives its response.
 *
 * @example
 * ```ts
 * import type { FetchLike } from "@strait/ts";
 *
 * const logged: FetchLike = (input, init) => {
 *   console.log(String(input));
 *   return fetch(input, init);
 * };
 * ```
 */
export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

/**
 * The options of {@link createClient}: those of every client, and the `fetch` to send requests with.
 *
 * @example
 * ```ts
 * import { createClient, type CreateClientOptions } from "@strait/ts";
 *
 * const options: CreateClientOptions = { apiUrl: "https://api.strait.dev", apiKey: "strait_..." };
 * const client = createClient(options);
 * ```
 */
export interface CreateClientOptions extends ClientOptions {
  /** The `fetch` to send requests with. Default: the global `fetch`. */
  readonly fetch?: FetchLike | undefined;
}

/**
 * The client of the Strait REST API. Every domain of the API is a property (`client.runs`, `client.jobs`, ...) whose
 * methods return Promises that reject with a {@link StraitError}.
 *
 * @example
 * ```ts
 * import { createClient, type StraitClient } from "@strait/ts";
 *
 * const client: StraitClient = createClient({ apiUrl: "https://api.strait.dev", apiKey: "strait_..." });
 * const page = await client.runs.list({ query: { status: "failed" } });
 * ```
 */
export interface StraitClient<A extends AnyApp | undefined = undefined>
  extends PromiseDomains,
    TypedCalls<A> {
  /**
   * Every item of a list operation, page after page.
   *
   * @example
   * ```ts
   * for await (const run of client.paginate(client.runs.list, { query: { status: "failed" } })) {
   *   console.log(run.id);
   * }
   * ```
   */
  readonly paginate: <I extends PagedInput, T>(
    list: (input: I) => Promise<Page<T>>,
    input?: I
  ) => AsyncIterable<T>;
  /**
   * The messages of a run's stream, until the run has ended.
   *
   * When the connection drops or the server closes it early, the stream is opened again after a pause: 0.5 seconds at
   * most, doubled each time up to 30 seconds, never less than the server's `Retry-After`, and 0.5 seconds again after
   * a message. Messages are not replayed, so the run is read after each reopen and its status is given as a
   * `status_change` message when it changed. It rejects when 10 tries in a row fail, at the first one with
   * `retry.maxRetries: 0`, and at once for an error that a new try does not fix, such as 401, 403 or 404.
   *
   * @example
   * ```ts
   * for await (const message of client.subscribe(runId)) {
   *   console.log(message.type, message.status);
   * }
   * ```
   */
  readonly subscribe: (runId: RunId) => AsyncIterable<RunStreamMessage>;
  /**
   * Triggers a job and waits for its run to end.
   *
   * @example
   * ```ts
   * const run = await client.triggerAndWait({ path: { job_id: jobId }, body: { payload: { orderId: "o_1" } } });
   * ```
   */
  readonly triggerAndWait: (
    input: Operations["trigger-job"]["input"],
    options?: WaitOptions
  ) => Promise<Run>;
  /**
   * Reads a run until it has ended, and gives it.
   *
   * @example
   * ```ts
   * const run = await client.waitForRun(runId, { timeout: "1m" });
   * ```
   */
  readonly waitForRun: (runId: RunId, options?: WaitOptions) => Promise<Run>;
}

/** The services a client needs, on the global `fetch` or one of the user. */
export const services = (fetch: FetchLike | undefined) => {
  const live = Layer.mergeAll(
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto
  );
  const program = Effect.all([
    HttpClient.HttpClient,
    SecureRandom.SecureRandom,
  ]).pipe(Effect.provide(live));
  const exit = Effect.runSyncExit(
    fetch === undefined
      ? program
      : program.pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            fetch as typeof globalThis.fetch
          )
        )
  );
  if (Exit.isFailure(exit)) {
    throw Cause.squash(exit.cause);
  }
  return exit.value;
};

const toPromiseDomains = (client: EffectClient): PromiseDomains => {
  const domains: Record<string, Record<string, unknown>> = {};
  for (const [name, domain] of Object.entries(client)) {
    if (typeof domain !== "object" || domain === null) {
      continue;
    }
    domains[name] = Object.fromEntries(
      Object.entries(
        domain as Record<
          string,
          (input?: unknown) => Effect.Effect<unknown, StraitError>
        >
      ).map(([method, fn]) => {
        const send = (input?: unknown) => runPromise(fn(input), callerOf(send));
        return [method, send];
      })
    );
  }
  return domains as unknown as PromiseDomains;
};

const fromPromise = <A>(
  promise: () => Promise<A>
): Effect.Effect<A, StraitError> =>
  Effect.tryPromise({
    try: promise,
    catch: (error) =>
      error instanceof Error && "_tag" in error && error._tag === "StraitError"
        ? (error as StraitError)
        : straitError("strait.transport", `A call failed: ${String(error)}`, {
            cause: error,
          }),
  });

/** A run of the Promise API. `result` gives the error of the run as a value; one of reading it rejects. */
const handleOf = (run: AnyHandle): RunHandle<unknown, WorkflowError> => {
  const handle: RunHandle<unknown, WorkflowError> = {
    id: run.id,
    cancel: (reason) => runPromise(run.cancel(reason), callerOf(handle.cancel)),
    messages: () => iterate(run.messages, callerOf(handle.messages)),
    output: (options) =>
      runPromise(run.output(options), callerOf(handle.output)),
    result: (options) =>
      runPromise(
        run.output(options).pipe(
          Effect.map((output) => ({ ok: true, output }) as const),
          Effect.catch((error) =>
            error instanceof WorkflowError || error.code === "strait.run_failed"
              ? Effect.succeed({ ok: false, error } as const)
              : Effect.fail(error)
          )
        ),
        callerOf(handle.result)
      ),
    replay: () =>
      runPromise(Effect.map(run.replay, handleOf), callerOf(handle.replay)),
    status: () => runPromise(run.status, callerOf(handle.status)),
  };
  return handle;
};

const triggeredOf = (triggered: AnyTriggered) =>
  triggered.started
    ? { ...handleOf(triggered), started: true as const }
    : triggered;

/** The typed calls of the Promise client. Their types say what the definitions say. */
const typedCalls = (calls: Calls): TypedCalls<undefined> => {
  const typed = {
    app: makeApp((target) => {
      const remote = {
        run: (id: RunId) => handleOf(calls.run(target, id)),
        trigger: (input: unknown, options?: JobTriggerOptions) =>
          runPromise(
            Effect.map(calls.trigger(target, input, options), triggeredOf),
            callerOf(remote.trigger)
          ),
      };
      return remote;
    }),
    run: (definition: unknown, id: RunId) =>
      handleOf(
        calls.run(
          runSync(targetOf(definition, "strait.run"), callerOf(typed.run)),
          id
        )
      ),
    sendEvent: (...sent: Parameters<Calls["sendEvent"]>) =>
      runPromise(calls.sendEvent(...sent), callerOf(typed.sendEvent)),
    trigger: (
      definition: unknown,
      input: unknown,
      options?: JobTriggerOptions
    ) =>
      runPromise(
        targetOf(definition, "strait.trigger").pipe(
          Effect.flatMap((target) => calls.trigger(target, input, options)),
          Effect.map(triggeredOf)
        ),
        callerOf(typed.trigger)
      ),
    triggerMany: (
      definition: unknown,
      inputs: readonly unknown[],
      options?: TriggerManyOptions
    ) =>
      runPromise(
        targetOf(definition, "strait.triggerMany").pipe(
          Effect.flatMap((target) =>
            calls.triggerMany(target, inputs, options)
          ),
          Effect.map((all) => all.map(triggeredOf))
        ),
        callerOf(typed.triggerMany)
      ),
  };
  return typed as unknown as TypedCalls<undefined>;
};

/**
 * Creates a client of the Strait REST API. Without options it reads `STRAIT_API_KEY` and `STRAIT_API_URL`. It checks
 * the options at once and throws a {@link StraitError} with code `strait.invalid_config` when one is wrong, or when there
 * is no API key. In a browser it takes no API key: pass `apiUrl`, a route of your server that adds the key.
 *
 * @example
 * ```ts
 * import { createClient } from "@strait/ts";
 *
 * const client = createClient(); // reads STRAIT_API_KEY and STRAIT_API_URL
 * const run = await client.runs.get({ path: { run_id: runId } });
 * ```
 */
export const createClient = <A extends AnyApp | undefined = undefined>(
  options: CreateClientOptions = {}
): StraitClient<A> => {
  const settings = runSync(
    resolveSettings(options).pipe(
      // The environment as it is now, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
      )
    ),
    callerOf(createClient)
  );
  const [http, random] = services(options.fetch);
  const client = clientFromSettings(settings, http, random);
  const helpers: Omit<
    StraitClient,
    keyof PromiseDomains | keyof TypedCalls<A>
  > = {
    paginate: (list, input) =>
      iterate(
        client.paginate((page) => fromPromise(() => list(page)), input),
        callerOf(helpers.paginate)
      ),
    waitForRun: (runId, waitOptions) =>
      runPromise(
        client.waitForRun(runId, waitOptions),
        callerOf(helpers.waitForRun)
      ),
    triggerAndWait: (input, waitOptions) =>
      runPromise(
        client.triggerAndWait(input, waitOptions),
        callerOf(helpers.triggerAndWait)
      ),
    subscribe: (runId) =>
      iterate(client.subscribe(runId), callerOf(helpers.subscribe)),
  };
  return {
    ...toPromiseDomains(client),
    ...helpers,
    ...typedCalls(makeCalls(client, random)),
  } as StraitClient<A>;
};
