/**
 * The run context of a job, in its Effect flavor: what job code may do on its run (logs, progress, heartbeat,
 * checkpoints, outputs, run data, job memory, spawn, continue, wait for event, cost). Every call goes through a guard
 * that turns `claim_lost` and `run_ended` into the end of the attempt (SDK-085).
 *
 * @module
 */
import { Deferred, Effect, Option, Predicate, Result, Semaphore } from "effect";
import type {
  JobRun,
  OpenedWait,
  SDKRunEvent,
  SpawnedRun,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import type { InputOf } from "../definition/carried";
import type { EventRef } from "../definition/event";
import { readDuration } from "../workflow/authoring/duration";
import type { Duration } from "../workflow/authoring/types";
import { decodeWith } from "./codec";
import type { RunApiShape } from "./run-api";
import type { SchemaInput } from "./schema";
import type {
  AnyJob,
  ChunkOptions,
  KeyValue,
  LogLevel,
  MemorySetOptions,
  OutputOptions,
  ProgressOptions,
  RunMeta,
  SpawnOptions,
  TraceContext,
  WaitForEventOptions,
} from "./types";

/**
 * Whether a value is a {@link StraitError}.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { isStraitError } from "@strait/ts/effect";
 *
 * const code = (error: unknown) => (isStraitError(error) ? error.code : "unknown");
 * ```
 */
export const isStraitError = (value: unknown): value is StraitError =>
  Predicate.isTagged(value, "StraitError");

/**
 * The codes that end an attempt: another attempt holds the run, the run has ended, or a signed call came without
 * its run token, so nothing the job saves would reach the run.
 */
export const ENDING_CODES: readonly string[] = [
  "claim_lost",
  "run_ended",
  "gone",
  "strait.missing_run_token",
];

/**
 * Whether an error ends the attempt (`claim_lost`, `run_ended`, `gone` or `strait.missing_run_token`).
 *
 * @example
 * ```ts
 * if (isEnding(error)) {
 *   // stop the work of this attempt
 * }
 * ```
 */
export const isEnding = (error: unknown): error is StraitError =>
  isStraitError(error) && ENDING_CODES.includes(error.code);

/** The largest number of events one call to `POST /events` takes. */
export const EVENTS_PER_CALL = 500;

/**
 * Watches the calls of an attempt: the first `claim_lost` or `run_ended` completes `ended`.
 */
export interface AttemptGuard {
  /** Done with the error that ended the attempt. */
  readonly ended: Deferred.Deferred<StraitError>;
  /** Runs a call, and ends the attempt when it fails with an ending code. */
  readonly guard: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

/** Makes the guard of one attempt. */
export const makeAttemptGuard: Effect.Effect<AttemptGuard> = Effect.map(
  Deferred.make<StraitError>(),
  (ended) => ({
    ended,
    guard: (effect) =>
      effect.pipe(
        Effect.tapError((error) =>
          isEnding(error) ? Deferred.succeed(ended, error) : Effect.void
        )
      ),
  })
);

/**
 * The log lines of an attempt, waiting to be sent. `push` takes a line at once; `flush` sends them, at most
 * {@link EVENTS_PER_CALL} a call. A failed send drops its lines: logs never fail the job.
 */
export interface LogBuffer {
  readonly flush: Effect.Effect<void>;
  readonly push: (event: SDKRunEvent) => void;
}

/** Makes the log buffer of an attempt. */
export const makeLogBuffer = (
  api: RunApiShape,
  attempt: AttemptGuard
): LogBuffer => {
  const pending: SDKRunEvent[] = [];
  return {
    push: (event) => {
      pending.push(event);
    },
    flush: Effect.gen(function* () {
      while (pending.length > 0) {
        const batch = pending.splice(0, EVENTS_PER_CALL);
        yield* Effect.ignore(attempt.guard(api.events(batch)));
      }
    }),
  };
};

/**
 * A store of keys: the run data, or the job memory.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { defineJob } from "@strait/ts/effect";
 *
 * export const counter = defineJob({ slug: "counter", input: Schema.Struct({}) }, (_input, ctx) =>
 *   Effect.gen(function* () {
 *     const seen = yield* ctx.memory.get("seen", Schema.Number);
 *     yield* ctx.memory.set("seen", (seen._tag === "Some" ? seen.value : 0) + 1);
 *   }),
 * );
 * ```
 */
export interface EffectStore<SetOptions> {
  /** Deletes a key. */
  readonly delete: (key: string) => Effect.Effect<void, StraitError>;
  /** The value of a key, or none. With a schema, the value is checked. */
  readonly get: {
    (key: string): Effect.Effect<Option.Option<unknown>, StraitError>;
    <A>(
      key: string,
      schema: SchemaInput<A>
    ): Effect.Effect<Option.Option<A>, StraitError>;
  };
  /** Every key and its value. */
  readonly list: Effect.Effect<readonly KeyValue[], StraitError>;
  /** Sets a key. */
  readonly set: (
    key: string,
    value: unknown,
    options?: SetOptions
  ) => Effect.Effect<void, StraitError>;
}

/**
 * The run context in its Effect flavor.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { defineJob, type RunContext } from "@strait/ts/effect";
 *
 * const step = (ctx: RunContext) => Effect.andThen(ctx.progress(50, "half way"), ctx.heartbeat);
 * export const report = defineJob({ slug: "report", input: Schema.Struct({}) }, (_input, ctx) => step(ctx));
 * ```
 */
export interface EffectRunContext<Input = never> {
  /** Adds annotations: an event of the run whose keys join its metadata. */
  readonly annotate: (
    annotations: Readonly<Record<string, string>>
  ) => Effect.Effect<void, StraitError>;
  /** The attempt, from 1. */
  readonly attempt: number;
  /** Saves a checkpoint, which the next attempt reads as `lastCheckpoint`. */
  readonly checkpoint: (state: unknown) => Effect.Effect<void, StraitError>;
  /** Sends a chunk of streamed output. */
  readonly chunk: (
    chunk: string,
    options?: ChunkOptions
  ) => Effect.Effect<void, StraitError>;
  /** Ends this run and starts a new one of the same job with this input, as a caller sends it. */
  readonly continue: (input: Input) => Effect.Effect<JobRun, StraitError>;
  /** The run data: keys that live as long as the run. */
  readonly data: EffectStore<never>;
  /** Renews the lease of the attempt. It never fails: an error of the server does not stop the job. */
  readonly heartbeat: Effect.Effect<void>;
  /** The last checkpoint the run saved. */
  readonly lastCheckpoint: unknown;
  /** When the last checkpoint was saved. */
  readonly lastCheckpointAt: string | undefined;
  /** Log lines, sent to the run's timeline in batches. They never fail. */
  readonly log: {
    readonly [L in LogLevel]: (
      message: string,
      data?: unknown
    ) => Effect.Effect<void>;
  };
  /** The job memory: keys shared by every run of the job. */
  readonly memory: EffectStore<MemorySetOptions>;
  /** Saves a named output. */
  readonly output: (
    key: string,
    value: unknown,
    options?: OutputOptions
  ) => Effect.Effect<void, StraitError>;
  /** The error of the previous attempt, when this one is a retry. */
  readonly previousError: string | undefined;
  /** Reports progress, from 0 to 100. */
  readonly progress: (
    percent: number,
    message: string,
    options?: ProgressOptions
  ) => Effect.Effect<void, StraitError>;
  /**
   * Adds to the cost of this execution, in millionths of a US dollar. The context keeps the sum and sends the total. A
   * cost whose report failed stays in the sum and goes with the next report, so do not report it again.
   */
  readonly reportCost: (
    costMicrousd: number
  ) => Effect.Effect<void, StraitError>;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  /**
   * Starts a run of another job with the input its caller sends, which its schema checks first. It gives the run and
   * not its output: to read the output of a child, call the job from a workflow with `step.invoke`.
   */
  readonly spawn: <J extends AnyJob>(
    job: J,
    input: InputOf<J>,
    options?: SpawnOptions
  ) => Effect.Effect<SpawnedRun, StraitError>;
  /** The trace headers of the call. */
  readonly trace: TraceContext | undefined;
  /** Opens a wait for an event of `defineEvent`: `ctx.waitForEvent(paid({ orderId }))`. */
  readonly waitForEvent: (
    event: EventRef,
    options?: WaitForEventOptions
  ) => Effect.Effect<OpenedWait, StraitError>;
}

/**
 * Adds a cost to the sum of an execution and reports the total, as Strait asks: each report replaces the one before.
 * One report goes at a time, with the total of that moment, so a slow one never puts an older total over a newer one.
 * A report whose cost went with another one sends nothing.
 */
const makeCostReporter = (
  report: (totalMicrousd: number) => Effect.Effect<void, StraitError>
): ((costMicrousd: number) => Effect.Effect<void, StraitError>) => {
  const oneAtATime = Semaphore.makeUnsafe(1);
  let total = 0;
  let sent: number | undefined;
  return (costMicrousd) =>
    Effect.suspend(() => {
      total += costMicrousd;
      const own = total;
      return Effect.suspend(() => {
        if (sent !== undefined && sent >= own) {
          return Effect.void;
        }
        const now = total;
        return Effect.tap(report(Math.round(now)), () =>
          Effect.sync(() => {
            sent = now;
          })
        );
      }).pipe(oneAtATime.withPermits(1));
    });
};

const MAX_ANNOTATIONS = 50;
const MAX_ANNOTATION_KEY = 128;
const MAX_ANNOTATION_VALUE = 1024;

const invalid = (what: string, field: string) =>
  Effect.fail(straitError("strait.invalid_input", what, { field }));

/** The seconds the server takes for a duration: whole ones, rounded up so a wait is never shorter than asked. */
const wholeSeconds = (
  timeout: Duration | undefined
): Effect.Effect<number | undefined, StraitError> => {
  if (timeout === undefined) {
    return Effect.undefined;
  }
  const ms = readDuration(timeout);
  return Result.isFailure(ms)
    ? invalid(`timeout ${ms.failure}`, "timeout")
    : Effect.succeed(Math.ceil(ms.success / 1000));
};

/** Refuses the name an option had before 0.8.0: code without types would lose the option in silence. */
const checkRenamed = (
  options: object | undefined,
  call: string,
  names: Readonly<Record<string, string>>
): Effect.Effect<void, StraitError> => {
  const old = Object.keys(names).find(
    (name) => options !== undefined && name in options
  );
  return old === undefined
    ? Effect.void
    : invalid(`${call} takes ${names[old]}, not ${old}`, old);
};

const checkKey = (
  key: string,
  field: string
): Effect.Effect<void, StraitError> => {
  if (key === "") {
    return invalid(`${field} must not be empty`, field);
  }
  if (key.includes("\u0000")) {
    return invalid(`${field} must not contain a NUL character`, field);
  }
  return Effect.void;
};

const checkAnnotations = (
  annotations: Readonly<Record<string, string>>
): Effect.Effect<void, StraitError> => {
  const entries = Object.entries(annotations);
  if (entries.length === 0) {
    return invalid("annotate needs at least one annotation", "annotations");
  }
  if (entries.length > MAX_ANNOTATIONS) {
    return invalid(
      `annotate takes at most ${MAX_ANNOTATIONS} annotations`,
      "annotations"
    );
  }
  for (const [key, value] of entries) {
    if (key.length > MAX_ANNOTATION_KEY) {
      return invalid(
        `the annotation key ${key.slice(0, 20)}... is longer than ${MAX_ANNOTATION_KEY} characters`,
        "annotations"
      );
    }
    if (value.length > MAX_ANNOTATION_VALUE) {
      return invalid(
        `the annotation ${key} is longer than ${MAX_ANNOTATION_VALUE} characters`,
        "annotations"
      );
    }
  }
  return Effect.void;
};

const checkPercent = (percent: number): Effect.Effect<void, StraitError> =>
  Number.isFinite(percent) && percent >= 0 && percent <= 100
    ? Effect.void
    : invalid(
        `percent must be a number from 0 to 100, not ${percent}`,
        "percent"
      );

const decodeOption = <A>(
  value: Option.Option<unknown>,
  schema: SchemaInput<A> | undefined,
  label: string
): Effect.Effect<Option.Option<unknown>, StraitError> =>
  Option.isNone(value) || schema === undefined
    ? Effect.succeed(value)
    : Effect.map(decodeWith(schema, value.value, label), Option.some);

/**
 * Builds the run context of one attempt on a run API.
 *
 * @example
 * ```ts
 * const attempt = yield* makeAttemptGuard;
 * const ctx = makeRunContext(api, meta, attempt, makeLogBuffer(api, attempt));
 * yield* ctx.progress(50, "half way");
 * ```
 */
export const makeRunContext = (
  api: RunApiShape,
  meta: RunMeta,
  attempt: AttemptGuard,
  logs: LogBuffer
): EffectRunContext<unknown> => {
  const { guard } = attempt;
  const addCost = makeCostReporter((total) => guard(api.reportCost(total)));
  const logAt =
    (level: LogLevel) =>
    (message: string, data?: unknown): Effect.Effect<void> =>
      Effect.sync(() =>
        logs.push(
          data === undefined
            ? { type: "log", level, message }
            : { type: "log", level, message, data }
        )
      );

  const dataGet = (key: string, schema?: SchemaInput<unknown>) =>
    checkKey(key, "key").pipe(
      Effect.andThen(guard(api.getData(key))),
      Effect.map(Option.map((state) => state.value)),
      Effect.flatMap((value) => decodeOption(value, schema, `run data ${key}`))
    );
  const memoryGet = (key: string, schema?: SchemaInput<unknown>) =>
    checkKey(key, "key").pipe(
      Effect.andThen(guard(api.getMemory(key))),
      Effect.map(Option.map((entry) => entry.value)),
      Effect.flatMap((value) =>
        decodeOption(value, schema, `job memory ${key}`)
      )
    );

  return {
    runId: meta.runId,
    attempt: meta.attempt,
    secrets: meta.secrets ?? {},
    previousError: meta.previousError,
    lastCheckpoint: meta.lastCheckpoint,
    lastCheckpointAt: meta.lastCheckpointAt,
    trace: meta.trace,
    log: {
      debug: logAt("debug"),
      info: logAt("info"),
      warn: logAt("warn"),
      error: logAt("error"),
    },
    annotate: (annotations) =>
      checkAnnotations(annotations).pipe(
        Effect.andThen(guard(api.events([{ type: "annotation", annotations }])))
      ),
    progress: (percent, message, options) =>
      checkPercent(percent).pipe(
        Effect.andThen(
          guard(
            api.progress({
              percent,
              message,
              ...(options?.step === undefined ? {} : { step: options.step }),
              ...(options?.etaSecs === undefined
                ? {}
                : { eta_secs: options.etaSecs }),
            })
          )
        )
      ),
    heartbeat: Effect.ignore(guard(api.heartbeat)),
    checkpoint: (state) => Effect.asVoid(guard(api.checkpoint({ state }))),
    output: (key, value, options) =>
      checkKey(key, "key").pipe(
        Effect.andThen(
          guard(
            api.output(
              options?.schema === undefined
                ? { output_key: key, value }
                : { output_key: key, value, schema: options.schema }
            )
          )
        )
      ),
    data: {
      get: dataGet as EffectStore<never>["get"],
      set: (key, value) =>
        checkKey(key, "key").pipe(
          Effect.andThen(guard(api.setData(key, value)))
        ),
      delete: (key) =>
        checkKey(key, "key").pipe(Effect.andThen(guard(api.deleteData(key)))),
      list: Effect.map(guard(api.listData), (all) =>
        all.map((state) => ({ key: state.state_key, value: state.value }))
      ),
    },
    memory: {
      get: memoryGet as EffectStore<MemorySetOptions>["get"],
      set: (key, value, options) =>
        checkKey(key, "key").pipe(
          Effect.andThen(guard(api.setMemory(key, value, options?.ttlSecs)))
        ),
      delete: (key) =>
        checkKey(key, "key").pipe(Effect.andThen(guard(api.deleteMemory(key)))),
      list: Effect.map(guard(api.listMemory), (all) =>
        all.map((entry) => ({ key: entry.memory_key, value: entry.value }))
      ),
    },
    spawn: (job, input, options) =>
      Effect.gen(function* () {
        yield* checkRenamed(options, "ctx.spawn", {
          awaitCompletion: "waitForRun",
          awaitTimeoutSecs: "timeout",
        });
        const timeout = yield* wholeSeconds(options?.timeout);
        yield* decodeWith(job.input, input, `input of the job "${job.slug}"`);
        return yield* guard(
          api.spawn({
            job_slug: job.slug,
            payload: input,
            ...(options?.waitForRun === undefined
              ? {}
              : { await_completion: options.waitForRun }),
            ...(timeout === undefined ? {} : { await_timeout_secs: timeout }),
          })
        );
      }),
    continue: (input) => guard(api.continue({ payload: input })),
    waitForEvent: ({ event }, options) =>
      Effect.gen(function* () {
        yield* checkRenamed(options, "ctx.waitForEvent", {
          timeoutSecs: "timeout",
        });
        const timeout = yield* wholeSeconds(options?.timeout);
        return yield* guard(
          api.waitForEvent({
            event_key: event,
            ...(timeout === undefined ? {} : { timeout_secs: timeout }),
            ...(options?.filter === undefined
              ? {}
              : { filter_expr: options.filter }),
            ...(options?.notifyUrl === undefined
              ? {}
              : { notify_url: options.notifyUrl }),
          })
        );
      }),
    reportCost: (costMicrousd) =>
      Number.isFinite(costMicrousd) && costMicrousd >= 0
        ? addCost(costMicrousd)
        : invalid(
            `costMicrousd must be a number of 0 or more, not ${costMicrousd}`,
            "costMicrousd"
          ),
    chunk: (chunk, options) =>
      guard(
        api.chunk({
          chunk,
          ...(options?.streamId === undefined
            ? {}
            : { stream_id: options.streamId }),
          ...(options?.done === undefined ? {} : { done: options.done }),
        })
      ),
  };
};
