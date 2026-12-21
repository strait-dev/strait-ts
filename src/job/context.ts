/**
 * The run context of a job, in its Effect flavor: what job code may do on its run (logs, progress, heartbeat,
 * checkpoints, outputs, run data, job memory, spawn, continue, wait for event, cost). Every call goes through a guard
 * that turns `claim_lost` and `run_ended` into the end of the attempt (SDK-085).
 *
 * @module
 */
import { Deferred, Effect, Option, Predicate } from "effect";
import type {
  JobRun,
  OpenedWait,
  SDKRunEvent,
  SpawnedRun,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import type { RunApiShape } from "./run-api";
import type { SchemaInput } from "./schema";
import { decodeWith } from "./schema";

/**
 * The trace headers of the call that started the run, to join its trace.
 *
 * @example
 * ```ts
 * import type { TraceContext } from "@strait/ts";
 *
 * const trace: TraceContext = { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" };
 * ```
 */
export interface TraceContext {
  readonly baggage?: string | undefined;
  readonly sentryTrace?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly tracestate?: string | undefined;
}

/**
 * What the server says about the attempt, given to the run context.
 *
 * @example
 * ```ts
 * import { RunId, type RunMeta } from "@strait/ts";
 *
 * const meta: RunMeta = { runId: RunId("run_1"), attempt: 1 };
 * ```
 */
export interface RunMeta {
  /** The attempt, from 1. */
  readonly attempt: number;
  /** The last checkpoint the run saved, when there is one. */
  readonly lastCheckpoint?: unknown;
  /** When the last checkpoint was saved. */
  readonly lastCheckpointAt?: string | undefined;
  /** The error of the previous attempt, when this one is a retry. */
  readonly previousError?: string | undefined;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets?: Readonly<Record<string, string>> | undefined;
  /** The trace headers of the call. */
  readonly trace?: TraceContext | undefined;
}

/** Whether a value is a {@link StraitError}. */
export const isStraitError = (value: unknown): value is StraitError =>
  Predicate.isTagged(value, "StraitError");

/** The codes that end an attempt: another attempt holds the run, or the run has ended. */
export const ENDING_CODES: readonly string[] = [
  "claim_lost",
  "run_ended",
  "gone",
];

/**
 * Whether an error ends the attempt (`claim_lost`, `run_ended`, or `gone`).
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

/** The level of a log line. */
export type LogLevel = "debug" | "info" | "warn" | "error";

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

/** Options of `progress`. */
export interface ProgressOptions {
  /** Seconds until the job expects to end. */
  readonly etaSecs?: number | undefined;
  /** The step the job is at. */
  readonly step?: string | undefined;
}

/** Options of `output`. */
export interface OutputOptions {
  /** The JSON Schema the server checks the value against. */
  readonly schema?: Readonly<Record<string, unknown>> | undefined;
}

/** Options of `spawn`. */
export interface SpawnOptions {
  /** Wait for the child to end before this run goes on. */
  readonly awaitCompletion?: boolean | undefined;
  /** Seconds to wait for the child, with `awaitCompletion`. */
  readonly awaitTimeoutSecs?: number | undefined;
}

/** Options of `waitForEvent`. */
export interface WaitForEventOptions {
  /** An expression the event must match. */
  readonly filter?: unknown;
  /** A URL the server calls when the event arrives. */
  readonly notifyUrl?: string | undefined;
  /** Seconds before the wait expires. The server refuses more than its maximum. */
  readonly timeoutSecs?: number | undefined;
}

/** Options of `memory.set`. */
export interface MemorySetOptions {
  /** Seconds the key lives. */
  readonly ttlSecs?: number | undefined;
}

/** Options of `chunk`. */
export interface ChunkOptions {
  /** Whether this is the last chunk of the stream. */
  readonly done?: boolean | undefined;
  /** The stream the chunk belongs to. */
  readonly streamId?: string | undefined;
}

/** A key and its value, as `data.list` and `memory.list` give them. */
export interface KeyValue {
  readonly key: string;
  readonly value: unknown;
}

/** A store of keys: the run data, or the job memory. */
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

/** The run context in its Effect flavor. */
export interface EffectRunContext {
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
  /** Ends this run and starts a new one of the same job with this payload. */
  readonly continue: (payload: unknown) => Effect.Effect<JobRun, StraitError>;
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
  /** Adds to the cost of the run, in millionths of a US dollar. */
  readonly reportCost: (
    costMicrousd: number
  ) => Effect.Effect<void, StraitError>;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Triggers a child job. */
  readonly spawn: (
    jobSlug: string,
    payload: unknown,
    options?: SpawnOptions
  ) => Effect.Effect<SpawnedRun, StraitError>;
  /** The trace headers of the call. */
  readonly trace: TraceContext | undefined;
  /** Opens a wait for an event. */
  readonly waitForEvent: (
    eventKey: string,
    options?: WaitForEventOptions
  ) => Effect.Effect<OpenedWait, StraitError>;
}

const MAX_ANNOTATIONS = 50;
const MAX_ANNOTATION_KEY = 128;
const MAX_ANNOTATION_VALUE = 1024;

const invalid = (what: string, field: string) =>
  Effect.fail(straitError("strait.invalid_input", what, { field }));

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
): EffectRunContext => {
  const { guard } = attempt;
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
    spawn: (jobSlug, payload, options) =>
      guard(
        api.spawn({
          job_slug: jobSlug,
          payload,
          ...(options?.awaitCompletion === undefined
            ? {}
            : { await_completion: options.awaitCompletion }),
          ...(options?.awaitTimeoutSecs === undefined
            ? {}
            : { await_timeout_secs: options.awaitTimeoutSecs }),
        })
      ),
    continue: (payload) => guard(api.continue({ payload })),
    waitForEvent: (eventKey, options) =>
      guard(
        api.waitForEvent({
          event_key: eventKey,
          ...(options?.timeoutSecs === undefined
            ? {}
            : { timeout_secs: options.timeoutSecs }),
          ...(options?.filter === undefined
            ? {}
            : { filter_expr: options.filter }),
          ...(options?.notifyUrl === undefined
            ? {}
            : { notify_url: options.notifyUrl }),
        })
      ),
    reportCost: (costMicrousd) =>
      Number.isFinite(costMicrousd) && costMicrousd >= 0
        ? guard(api.reportCost(Math.round(costMicrousd)))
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
