/**
 * The run API: what job code may do on its own run, under `/v2/sdk/runs/{run_id}/...` with the run token. `RunApi` is
 * the port; this module has its HTTP adapter (the generated `sdk` domain) and its in-memory adapter. The worker lane
 * adds a third, on the worker stream.
 *
 * @module
 */
import { Effect, Option, Ref, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";
import type { EffectDomains } from "../client/_generated/effect-domains";
import type {
  JobMemory,
  JobRun,
  RunCheckpoint,
  RunState,
  SDKCheckpointRequest,
  SDKContinueRequest,
  SDKOutputRequest,
  SDKProgressRequest,
  SDKRunEvent,
  SDKSpawnRequest,
  SDKStreamChunkRequest,
  SpawnedRun,
} from "../client/_generated/types";
import { clientFromSettings } from "../client/client";
import { resolveSettings } from "../client/config";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import { pathProblem } from "../client/path-value";
import type { Duration } from "../duration";
import { renamedOption } from "../renamed";

/**
 * The calls of the run API, on one run. Each fails with a {@link StraitError}.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { RunApi, type RunApiShape } from "@strait/ts/effect";
 *
 * const beat = (api: RunApiShape) => api.heartbeat;
 * const program = Effect.gen(function* () {
 *   const api = yield* RunApi;
 *   yield* beat(api);
 * });
 * ```
 */
export interface RunApiShape {
  /** Saves a checkpoint. */
  readonly checkpoint: (
    body: SDKCheckpointRequest
  ) => Effect.Effect<RunCheckpoint, StraitError>;
  /** Sends a chunk of streamed output. */
  readonly chunk: (
    body: SDKStreamChunkRequest
  ) => Effect.Effect<void, StraitError>;
  /** Records the result of the run. */
  readonly complete: (result: unknown) => Effect.Effect<void, StraitError>;
  /** Ends this run and starts a new one of the same job with a new payload. */
  readonly continue: (
    body: SDKContinueRequest
  ) => Effect.Effect<JobRun, StraitError>;
  /** Deletes one key of the run data. */
  readonly deleteData: (key: string) => Effect.Effect<void, StraitError>;
  /** Deletes one key of the job memory. */
  readonly deleteMemory: (key: string) => Effect.Effect<void, StraitError>;
  /** Writes log and annotation events to the run's timeline, at most 500 a call. */
  readonly events: (
    events: readonly SDKRunEvent[]
  ) => Effect.Effect<void, StraitError>;
  /** Records the failure of the run. */
  readonly fail: (error: string) => Effect.Effect<void, StraitError>;
  /** Reads one key of the run data; none when it is not set. */
  readonly getData: (
    key: string
  ) => Effect.Effect<Option.Option<RunState>, StraitError>;
  /** Reads one key of the job memory; none when it is not set. */
  readonly getMemory: (
    key: string
  ) => Effect.Effect<Option.Option<JobMemory>, StraitError>;
  /** Renews the lease of the attempt. */
  readonly heartbeat: Effect.Effect<void, StraitError>;
  /** Every key of the run data. */
  readonly listData: Effect.Effect<readonly RunState[], StraitError>;
  /** Every key of the job memory. */
  readonly listMemory: Effect.Effect<readonly JobMemory[], StraitError>;
  /** Saves a named output. */
  readonly output: (body: SDKOutputRequest) => Effect.Effect<void, StraitError>;
  /** Reports progress. */
  readonly progress: (
    body: SDKProgressRequest
  ) => Effect.Effect<void, StraitError>;
  /** Reports what this execution cost so far, in millionths of a US dollar: a total, not an increment. */
  readonly reportCost: (
    totalMicrousd: number
  ) => Effect.Effect<void, StraitError>;
  /** The run these calls act on. */
  readonly runId: RunId;
  /** Sets one key of the run data. */
  readonly setData: (
    key: string,
    value: unknown
  ) => Effect.Effect<void, StraitError>;
  /** Sets one key of the job memory, with an optional time to live. */
  readonly setMemory: (
    key: string,
    value: unknown,
    ttlSecs?: number
  ) => Effect.Effect<void, StraitError>;
  /** Triggers a child job. */
  readonly spawn: (
    body: SDKSpawnRequest
  ) => Effect.Effect<SpawnedRun, StraitError>;
}

/**
 * What the HTTP adapter of the run API needs.
 *
 * @example
 * ```ts
 * import { makeHttpRunApi, RunId, type HttpRunApiOptions } from "@strait/ts/effect";
 *
 * const options: HttpRunApiOptions = { apiUrl: "https://strait.example.com", runId: RunId("run_1"), runToken };
 * const api = makeHttpRunApi(options);
 * ```
 */
export interface HttpRunApiOptions {
  /**
   * Allows plain `http://` for a host that is not local, such as `http://strait:8080` in a private network. The run
   * token then travels without encryption. Default: `STRAIT_ALLOW_HTTP`, else `false`.
   */
  readonly allowHttp?: boolean | undefined;
  /** The URL of the Strait API. */
  readonly apiUrl: string;
  /** The run. */
  readonly runId: RunId;
  /** The run token of the attempt, which the server sends with the call. */
  readonly runToken: string;
  /** How long a request may take. Default `"30s"`. */
  readonly timeout?: Duration | undefined;
}

const orNone = <A>(
  effect: Effect.Effect<A, StraitError>
): Effect.Effect<Option.Option<A>, StraitError> =>
  effect.pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (error) => error.code === "not_found",
      () => Effect.succeed(Option.none<A>())
    )
  );

/** The run API on the generated `sdk` domain of the client. */
export const runApiFromSdk = (
  sdk: EffectDomains["sdk"],
  runId: RunId
): RunApiShape => {
  const path = { run_id: runId };
  return {
    runId,
    heartbeat: Effect.asVoid(sdk.heartbeat({ path })),
    events: (events) =>
      Effect.asVoid(sdk.createEvents({ path, body: { events } })),
    progress: (body) => Effect.asVoid(sdk.reportProgress({ path, body })),
    checkpoint: (body) => sdk.createCheckpoint({ path, body }),
    output: (body) => Effect.asVoid(sdk.createOutput({ path, body })),
    getData: (key) =>
      orNone(sdk.getState({ path: { ...path, state_key: key } })),
    setData: (key, value) =>
      Effect.asVoid(sdk.setState({ path, body: { key, value } })),
    deleteData: (key) =>
      Effect.asVoid(sdk.deleteState({ path: { ...path, state_key: key } })),
    listData: Effect.map(sdk.listState({ path }), (page) => page.data ?? []),
    getMemory: (key) =>
      orNone(sdk.getMemory({ path: { ...path, memory_key: key } })),
    setMemory: (key, value, ttlSecs) =>
      Effect.asVoid(
        sdk.setMemory({
          path: { ...path, memory_key: key },
          body:
            ttlSecs === undefined ? { value } : { value, ttl_secs: ttlSecs },
        })
      ),
    deleteMemory: (key) =>
      Effect.asVoid(sdk.deleteMemory({ path: { ...path, memory_key: key } })),
    listMemory: Effect.map(sdk.listMemory({ path }), (page) => page.data ?? []),
    spawn: (body) => sdk.spawn({ path, body }),
    continue: (body) => sdk.continue({ path, body }),
    reportCost: (costMicrousd) =>
      Effect.asVoid(
        sdk.reportCost({ path, body: { cost_microusd: costMicrousd } })
      ),
    chunk: (body) => Effect.asVoid(sdk.createChunk({ path, body })),
    complete: (result) =>
      Effect.asVoid(sdk.complete({ path, body: { result } })),
    fail: (error) => Effect.asVoid(sdk.fail({ path, body: { error } })),
  };
};

/**
 * Builds the HTTP run API of one attempt on the `HttpClient` of the context.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeHttpRunApi } from "@strait/ts/effect";
 *
 * const program = Effect.gen(function* () {
 *   const api = yield* makeHttpRunApi({ apiUrl: "https://strait.example.com", runToken, runId });
 *   yield* api.heartbeat;
 * });
 * ```
 */
export const makeHttpRunApi = Effect.fn("makeHttpRunApi")(function* (
  options: HttpRunApiOptions
) {
  const renamed = renamedOption("runApi", options, "The run API");
  if (renamed !== undefined) {
    return yield* straitError(
      "strait.invalid_config",
      `${renamed.what}. ${renamed.fix}`,
      { field: renamed.old }
    );
  }
  const settings = yield* resolveSettings({
    allowHttp: options.allowHttp,
    apiUrl: options.apiUrl,
    apiKey: options.runToken,
    timeout: options.timeout,
  });
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const client = clientFromSettings(settings, http, random);
  return runApiFromSdk(client.sdk, options.runId);
});

/**
 * One call the in-memory run API received.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeMemoryRunApi, type RunApiCall } from "@strait/ts/effect";
 *
 * const beats = Effect.gen(function* () {
 *   const memory = yield* makeMemoryRunApi();
 *   const calls: readonly RunApiCall[] = yield* memory.calls;
 *   return calls.filter((call) => call.name === "heartbeat").length;
 * });
 * ```
 */
export interface RunApiCall {
  /** What the call was given. */
  readonly input: unknown;
  /** The name of the call, such as `heartbeat` or `events`. */
  readonly name: keyof Omit<RunApiShape, "runId">;
}

/**
 * The in-memory run API and what it saw.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeMemoryRunApi, type MemoryRunApi } from "@strait/ts/effect";
 *
 * const memory: MemoryRunApi = await Effect.runPromise(makeMemoryRunApi());
 * await Effect.runPromise(memory.api.heartbeat);
 * ```
 */
export interface MemoryRunApi {
  /** The run API. */
  readonly api: RunApiShape;
  /** Every call so far, in order. */
  readonly calls: Effect.Effect<readonly RunApiCall[]>;
  /** The run data as it is now, by key. */
  readonly data: Effect.Effect<Readonly<Record<string, unknown>>>;
  /** The job memory as it is now, by key. */
  readonly memory: Effect.Effect<Readonly<Record<string, unknown>>>;
}

/**
 * Options of {@link makeMemoryRunApi}.
 *
 * @example
 * ```ts
 * import { makeMemoryRunApi, straitError, type MemoryRunApiOptions } from "@strait/ts/effect";
 *
 * const options: MemoryRunApiOptions = {
 *   failWith: (call) => (call.name === "heartbeat" ? straitError("claim_lost", "Another attempt holds the run") : undefined),
 * };
 * const memory = makeMemoryRunApi(options);
 * ```
 */
export interface MemoryRunApiOptions {
  /** The run data before the first call, by key. */
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  /** Makes a call fail: return an error to fail it, or nothing to let it through. */
  readonly failWith?:
    | ((call: RunApiCall) => StraitError | undefined)
    | undefined;
  /** The job memory before the first call, by key: what earlier runs of the job kept. */
  readonly memory?: Readonly<Record<string, unknown>> | undefined;
  /** The run. Default `run_test`. */
  readonly runId?: RunId | undefined;
}

/** Refuses the keys the HTTP run API refuses, since it puts them into a path. */
const withPathKey = <A>(
  name: "state_key" | "memory_key",
  key: string,
  effect: Effect.Effect<A, StraitError>
): Effect.Effect<A, StraitError> => {
  const problem = pathProblem(key);
  return problem === undefined
    ? effect
    : Effect.fail(
        straitError(
          "strait.invalid_input",
          `The call needs path.${name}, which ${problem}`,
          { field: `path.${name}` }
        )
      );
};

const JsonText = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeUnknownEffect(JsonText);
const decodeJson = Schema.decodeUnknownEffect(JsonText);

/** A value as Strait gives it back: through JSON, so a `Date` is its text. */
const stored = (value: unknown): Effect.Effect<unknown, StraitError> =>
  encodeJson(value ?? null).pipe(
    Effect.flatMap(decodeJson),
    Effect.mapError((error) =>
      straitError(
        "strait.invalid_input",
        `The value cannot be stored as JSON: ${error.message}`,
        { field: "body" }
      )
    )
  );

const EPOCH = "1970-01-01T00:00:00.000Z";
const now = () => EPOCH;

/**
 * An in-memory run API: it keeps run data and job memory in maps and records every call. For tests.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeMemoryRunApi } from "@strait/ts/effect";
 *
 * const program = Effect.gen(function* () {
 *   const { api, calls } = yield* makeMemoryRunApi();
 *   yield* api.heartbeat;
 *   return yield* calls; // [{ name: "heartbeat", input: undefined }]
 * });
 * ```
 */
export const makeMemoryRunApi = Effect.fn("makeMemoryRunApi")(function* (
  options: MemoryRunApiOptions = {}
) {
  const runId = options.runId ?? ("run_test" as RunId);
  const calls = yield* Ref.make<readonly RunApiCall[]>([]);
  const mapOf = (values: Readonly<Record<string, unknown>> = {}) =>
    Effect.forEach(Object.entries(values), ([key, value]) =>
      Effect.map(stored(value), (json) => [key, json] as const)
    ).pipe(
      Effect.flatMap((entries) =>
        Ref.make<ReadonlyMap<string, unknown>>(new Map(entries))
      )
    );
  const data = yield* mapOf(options.data);
  const memory = yield* mapOf(options.memory);
  const checkpoints = yield* Ref.make(0);
  const spawned = yield* Ref.make<readonly string[]>([]);

  const record = <A>(
    name: RunApiCall["name"],
    input: unknown,
    effect: Effect.Effect<A, StraitError>
  ): Effect.Effect<A, StraitError> =>
    Effect.gen(function* () {
      const call: RunApiCall = { name, input };
      yield* Ref.update(calls, (all) => [...all, call]);
      const error = options.failWith?.(call);
      if (error !== undefined) {
        return yield* error;
      }
      return yield* effect;
    });

  const set = (
    ref: Ref.Ref<ReadonlyMap<string, unknown>>,
    key: string,
    value: unknown
  ) =>
    Effect.flatMap(stored(value), (json) =>
      Ref.update(ref, (map) => new Map([...map, [key, json]]))
    );
  const remove = (ref: Ref.Ref<ReadonlyMap<string, unknown>>, key: string) =>
    Ref.update(ref, (map) => new Map([...map].filter(([k]) => k !== key)));
  const state = (key: string, value: unknown): RunState => ({
    run_id: runId,
    state_key: key,
    updated_at: now(),
    value,
  });
  const memo = (key: string, value: unknown): JobMemory =>
    ({
      id: `mem_${key}`,
      job_id: "job_test",
      project_id: "proj_test",
      memory_key: key,
      created_at: now(),
      updated_at: now(),
      size_bytes: 0,
      value,
    }) as JobMemory;

  const api: RunApiShape = {
    runId,
    heartbeat: record("heartbeat", undefined, Effect.void),
    events: (events) => record("events", events, Effect.void),
    progress: (body) => record("progress", body, Effect.void),
    checkpoint: (body) =>
      record(
        "checkpoint",
        body,
        Ref.updateAndGet(checkpoints, (n) => n + 1).pipe(
          Effect.map(
            (sequence): RunCheckpoint => ({
              id: `chk_${sequence}`,
              run_id: runId,
              sequence,
              source: body.source ?? "sdk",
              state: body.state,
              created_at: now(),
            })
          )
        )
      ),
    output: (body) => record("output", body, Effect.void),
    getData: (key) =>
      withPathKey(
        "state_key",
        key,
        record(
          "getData",
          key,
          Ref.get(data).pipe(
            Effect.map((map) =>
              map.has(key)
                ? Option.some(state(key, map.get(key)))
                : Option.none()
            )
          )
        )
      ),
    setData: (key, value) =>
      record("setData", { key, value }, set(data, key, value)),
    deleteData: (key) =>
      withPathKey(
        "state_key",
        key,
        record("deleteData", key, remove(data, key))
      ),
    listData: record(
      "listData",
      undefined,
      Ref.get(data).pipe(
        Effect.map((map) => [...map].map(([k, v]) => state(k, v)))
      )
    ),
    getMemory: (key) =>
      withPathKey(
        "memory_key",
        key,
        record(
          "getMemory",
          key,
          Ref.get(memory).pipe(
            Effect.map((map) =>
              map.has(key)
                ? Option.some(memo(key, map.get(key)))
                : Option.none()
            )
          )
        )
      ),
    setMemory: (key, value, ttlSecs) =>
      withPathKey(
        "memory_key",
        key,
        record("setMemory", { key, value, ttlSecs }, set(memory, key, value))
      ),
    deleteMemory: (key) =>
      withPathKey(
        "memory_key",
        key,
        record("deleteMemory", key, remove(memory, key))
      ),
    listMemory: record(
      "listMemory",
      undefined,
      Ref.get(memory).pipe(
        Effect.map((map) => [...map].map(([k, v]) => memo(k, v)))
      )
    ),
    spawn: (body) =>
      record(
        "spawn",
        body,
        Ref.updateAndGet(spawned, (all) => [...all, body.job_slug]).pipe(
          Effect.map((all) => {
            const nth = all.filter((slug) => slug === body.job_slug).length;
            return {
              id: `run_child_${body.job_slug}${nth === 1 ? "" : `_${nth}`}` as RunId,
              job_id: "job_child",
              parent_run_id: runId,
              project_id: "proj_test",
              status: "queued",
              triggered_by: "sdk",
            } as SpawnedRun;
          })
        )
      ),
    continue: (body) =>
      record(
        "continue",
        body,
        Effect.fail(
          straitError(
            "not_supported_for_kind",
            "The in-memory run API does not start new runs on continue"
          )
        )
      ),
    reportCost: (costMicrousd) =>
      record("reportCost", costMicrousd, Effect.void),
    chunk: (body) => record("chunk", body, Effect.void),
    complete: (result) => record("complete", result, Effect.void),
    fail: (error) => record("fail", error, Effect.void),
  };
  const made: MemoryRunApi = {
    api,
    calls: Ref.get(calls),
    data: Effect.map(Ref.get(data), Object.fromEntries),
    memory: Effect.map(Ref.get(memory), Object.fromEntries),
  };
  return made;
});
