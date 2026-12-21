/**
 * The Promise flavor of jobs: `defineJob` with an async handler, and the run context as plain async functions. This
 * is the edge where the Effects of the run context run (docs/effect.md).
 *
 * @module
 */
import { Effect, Option, Predicate } from "effect";
import type { EffectDomains } from "../client/_generated/domains";
import type {
  JobRun,
  OpenedWait,
  SpawnedRun,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import type { StraitClient } from "../client/promise";
import { runPromise } from "../client/promise";
import type {
  ChunkOptions,
  EffectRunContext,
  EffectStore,
  KeyValue,
  LogLevel,
  MemorySetOptions,
  OutputOptions,
  ProgressOptions,
  RunMeta,
  SpawnOptions,
  TraceContext,
  WaitForEventOptions,
} from "./context";
import {
  isEnding,
  isStraitError,
  makeAttemptGuard,
  makeLogBuffer,
  makeRunContext,
} from "./context";
import { makeMemoryRunApi, runApiFromSdk } from "./run-api";
import type { SchemaInput } from "./schema";

/**
 * A store of keys: the run data (`ctx.data`) or the job memory (`ctx.memory`).
 *
 * @example
 * ```ts
 * await ctx.data.set("cursor", 42);
 * const cursor = await ctx.data.get("cursor", Schema.Number); // 42, or undefined when not set
 * ```
 */
export interface Store<SetOptions> {
  /** Deletes a key. */
  readonly delete: (key: string) => Promise<void>;
  /** The value of a key, or `undefined` when it is not set. With a schema, the value is checked. */
  readonly get: {
    (key: string): Promise<unknown>;
    <A>(key: string, schema: SchemaInput<A>): Promise<A | undefined>;
  };
  /** Every key and its value. */
  readonly list: () => Promise<readonly KeyValue[]>;
  /** Sets a key. */
  readonly set: (
    key: string,
    value: unknown,
    options?: SetOptions
  ) => Promise<void>;
}

/**
 * The run context a job handler gets: what job code may do on its run. Every call that fails rejects with a
 * `StraitError`. When the server answers `claim_lost` or `run_ended`, `signal` aborts: stop the work.
 *
 * @example
 * ```ts
 * import { defineJob } from "@strait/ts";
 *
 * export const importFile = defineJob({ slug: "import-file", input: ImportInput }, async (input, ctx) => {
 *   ctx.log.info("starting", { file: input.file });
 *   await ctx.progress(50, "half way");
 *   await ctx.checkpoint({ line: 1000 });
 *   if (ctx.signal.aborted) return;
 *   await ctx.data.set("lines", 2000);
 * });
 * ```
 */
export interface RunContext {
  /** Adds annotations: an event of the run whose keys join its metadata. */
  readonly annotate: (
    annotations: Readonly<Record<string, string>>
  ) => Promise<void>;
  /** The attempt, from 1. */
  readonly attempt: number;
  /** Saves a checkpoint, which the next attempt reads as `lastCheckpoint`. */
  readonly checkpoint: (state: unknown) => Promise<void>;
  /** Sends a chunk of streamed output. */
  readonly chunk: (chunk: string, options?: ChunkOptions) => Promise<void>;
  /** Ends this run and starts a new one of the same job with this payload. */
  readonly continue: (payload: unknown) => Promise<JobRun>;
  /** The run data: keys that live as long as the run. */
  readonly data: Store<never>;
  /** Renews the lease of the attempt. It never rejects. */
  readonly heartbeat: () => Promise<void>;
  /** The last checkpoint the run saved. */
  readonly lastCheckpoint: unknown;
  /** When the last checkpoint was saved. */
  readonly lastCheckpointAt: string | undefined;
  /** Log lines, sent to the run's timeline in batches. They never throw. */
  readonly log: {
    readonly [L in LogLevel]: (message: string, data?: unknown) => void;
  };
  /** The job memory: keys shared by every run of the job. */
  readonly memory: Store<MemorySetOptions>;
  /** Saves a named output. */
  readonly output: (
    key: string,
    value: unknown,
    options?: OutputOptions
  ) => Promise<void>;
  /** The error of the previous attempt, when this one is a retry. */
  readonly previousError: string | undefined;
  /** Reports progress, from 0 to 100. */
  readonly progress: (
    percent: number,
    message: string,
    options?: ProgressOptions
  ) => Promise<void>;
  /** Adds to the cost of the run, in millionths of a US dollar. */
  readonly reportCost: (costMicrousd: number) => Promise<void>;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Aborts when the attempt must stop: the run was taken over or has ended. */
  readonly signal: AbortSignal;
  /** Triggers a child job. */
  readonly spawn: (
    jobSlug: string,
    payload: unknown,
    options?: SpawnOptions
  ) => Promise<SpawnedRun>;
  /** The trace headers of the call. */
  readonly trace: TraceContext | undefined;
  /** Opens a wait for an event. */
  readonly waitForEvent: (
    eventKey: string,
    options?: WaitForEventOptions
  ) => Promise<OpenedWait>;
}

/** Runs a call of the run context. */
type Runner = <A>(effect: Effect.Effect<A, StraitError>) => Promise<A>;

const toStore = <S>(store: EffectStore<S>, run: Runner): Store<S> => ({
  get: ((key: string, schema?: SchemaInput<unknown>) =>
    run(
      Effect.map(
        schema === undefined ? store.get(key) : store.get(key, schema),
        Option.getOrUndefined
      )
    )) as Store<S>["get"],
  set: (key, value, options) => run(store.set(key, value, options)),
  delete: (key) => run(store.delete(key)),
  list: () => run(store.list),
});

/**
 * The Promise run context over the Effect one. Its `signal` aborts with `signal`, and at once when a call answers
 * `claim_lost` or `run_ended`, before the call rejects.
 *
 * @example
 * ```ts
 * const ctx = toPromiseContext(effectCtx, signal);
 * ```
 */
export const toPromiseContext = (
  ctx: EffectRunContext,
  signal: AbortSignal
): RunContext => {
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
    });
  }
  const run: Runner = (effect) =>
    runPromise(
      Effect.tapError(effect, (error) =>
        Effect.sync(() => {
          if (isEnding(error)) {
            controller.abort(error);
          }
        })
      )
    );
  return contextWith(ctx, controller.signal, run);
};

const contextWith = (
  ctx: EffectRunContext,
  signal: AbortSignal,
  run: Runner
): RunContext => ({
  runId: ctx.runId,
  attempt: ctx.attempt,
  signal,
  secrets: ctx.secrets,
  previousError: ctx.previousError,
  lastCheckpoint: ctx.lastCheckpoint,
  lastCheckpointAt: ctx.lastCheckpointAt,
  trace: ctx.trace,
  log: {
    debug: (message, data) => Effect.runSync(ctx.log.debug(message, data)),
    info: (message, data) => Effect.runSync(ctx.log.info(message, data)),
    warn: (message, data) => Effect.runSync(ctx.log.warn(message, data)),
    error: (message, data) => Effect.runSync(ctx.log.error(message, data)),
  },
  annotate: (annotations) => run(ctx.annotate(annotations)),
  progress: (percent, message, options) =>
    run(ctx.progress(percent, message, options)),
  heartbeat: () => run(ctx.heartbeat),
  checkpoint: (state) => run(ctx.checkpoint(state)),
  output: (key, value, options) => run(ctx.output(key, value, options)),
  data: toStore(ctx.data, run),
  memory: toStore(ctx.memory, run),
  spawn: (jobSlug, payload, options) =>
    run(ctx.spawn(jobSlug, payload, options)),
  continue: (payload) => run(ctx.continue(payload)),
  waitForEvent: (eventKey, options) => run(ctx.waitForEvent(eventKey, options)),
  reportCost: (costMicrousd) => run(ctx.reportCost(costMicrousd)),
  chunk: (chunk, options) => run(ctx.chunk(chunk, options)),
});

/**
 * A client whose `sdk` domain the run context calls: a client made with the run token of the attempt.
 *
 * @example
 * ```ts
 * import { createClient, type StraitClientLike } from "@strait/ts";
 *
 * const client: StraitClientLike = createClient({ baseUrl: "https://api.strait.dev", apiKey: runToken });
 * ```
 */
export type StraitClientLike = Pick<StraitClient, "sdk">;

/** Options of {@link createRunContextFromClient}. */
export interface CreateRunContextOptions
  extends Omit<RunMeta, "runId" | "attempt"> {
  /** The attempt, from 1. Default 1. */
  readonly attempt?: number | undefined;
  /** The signal of the attempt. Default: one that never aborts. */
  readonly signal?: AbortSignal | undefined;
}

const fromPromiseSdk = (sdk: StraitClientLike["sdk"]): EffectDomains["sdk"] =>
  Object.fromEntries(
    Object.entries(sdk).map(([name, method]) => [
      name,
      (input: unknown) =>
        Effect.tryPromise({
          try: () => (method as (input: unknown) => Promise<unknown>)(input),
          catch: (cause) =>
            isStraitError(cause)
              ? cause
              : straitError(
                  "strait.transport",
                  cause instanceof Error ? cause.message : String(cause)
                ),
        }),
    ])
  ) as unknown as EffectDomains["sdk"];

const AttemptSourceKey = Symbol.for("@strait/ts/job/AttemptSource");

/** The run API and the run a {@link RunContext} was made on. */
export interface AttemptSource {
  readonly api: Parameters<typeof makeRunContext>[0];
  readonly meta: RunMeta;
}

/**
 * The run API and the run of a context this module made, so `job.run` runs the attempt on the same run API. A copy
 * of the context made with spread, as the worker makes, keeps it.
 *
 * @example
 * ```ts
 * const source = attemptSourceOf(ctx);
 * ```
 */
export const attemptSourceOf = (ctx: object): AttemptSource | undefined => {
  const source: unknown = Reflect.get(ctx, AttemptSourceKey);
  return Predicate.hasProperty(source, "api") &&
    Predicate.hasProperty(source, "meta")
    ? (source as AttemptSource)
    : undefined;
};

const contextOn = (
  api: Parameters<typeof makeRunContext>[0],
  meta: RunMeta,
  signal: AbortSignal
): RunContext => {
  const attempt = Effect.runSync(makeAttemptGuard);
  const logs = makeLogBuffer(api, attempt);
  const eager = {
    push: (event: Parameters<typeof logs.push>[0]) => {
      logs.push(event);
      void Effect.runPromise(logs.flush);
    },
    flush: logs.flush,
  };
  const source: AttemptSource = { api, meta };
  return Object.assign(
    toPromiseContext(makeRunContext(api, meta, attempt, eager), signal),
    { [AttemptSourceKey]: source }
  );
};

/**
 * A run context on a client made with the run token. Each log line is sent at once; `runJob` batches them instead.
 *
 * @example
 * ```ts
 * import { createClient, createRunContextFromClient, RunId } from "@strait/ts";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: runToken });
 * const ctx = createRunContextFromClient(client, RunId("run_1"), { attempt: 2 });
 * await ctx.heartbeat();
 * ```
 */
export const createRunContextFromClient = (
  client: StraitClientLike,
  runId: RunId | string,
  options: CreateRunContextOptions = {}
): RunContext => {
  const id = runId as RunId;
  const { attempt, signal, ...rest } = options;
  return contextOn(
    runApiFromSdk(fromPromiseSdk(client.sdk), id),
    { ...rest, runId: id, attempt: attempt ?? 1 },
    signal ?? new AbortController().signal
  );
};

/**
 * A run context that sends nothing: its calls go to an in-memory run API. For a handler called without a run token.
 *
 * @example
 * ```ts
 * import { detachedRunContext, RunId } from "@strait/ts";
 *
 * const ctx = detachedRunContext({ runId: RunId("run_local"), attempt: 1 });
 * ```
 */
export const detachedRunContext = (
  meta: RunMeta,
  signal?: AbortSignal
): RunContext =>
  contextOn(
    Effect.runSync(makeMemoryRunApi({ runId: meta.runId })).api,
    meta,
    signal ?? new AbortController().signal
  );
