/**
 * Jobs: `defineJob` in its Effect flavor, and `runJob`, which runs one attempt of a job on a run API. `runJob` sends a
 * heartbeat while the handler runs, sends the logs in batches, and stops the handler when the server answers
 * `claim_lost` or `run_ended` (SDK-085).
 *
 * @module
 */
import {
  Cause,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Formatter,
  Ref,
  Schema,
} from "effect";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { JobContext } from "../serve/job-call";
import type { EffectRunContext, RunMeta } from "./context";
import {
  isEnding,
  isStraitError,
  makeAttemptGuard,
  makeLogBuffer,
  makeRunContext,
} from "./context";
import type { RunContext } from "./promise";
import type { RunApiShape } from "./run-api";
import type { SchemaAdapter, SchemaInput, StandardSchemaLike } from "./schema";
import {
  decodeWith,
  encodeWith,
  toSchemaAdapter,
  toStandardSchema,
} from "./schema";

/**
 * What a job is: its slug, the schema of its input and, when it has one, of its output.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { JobDefinition } from "@strait/ts";
 *
 * const definition: JobDefinition<{ readonly orderId: string }, never> = {
 *   slug: "charge-order",
 *   input: Schema.Struct({ orderId: Schema.String }),
 * };
 * ```
 */
export interface JobDefinition<I, O> {
  /** What the job does. */
  readonly description?: string | undefined;
  /** The schema of the input. The input is checked before the handler runs. */
  readonly input: SchemaInput<I>;
  /** A name for people. Default: the slug. */
  readonly name?: string | undefined;
  /** The schema of the output. The output is checked before it is sent. */
  readonly output?: SchemaInput<O> | undefined;
  /** The slug, unique in the project: lowercase letters, digits and dashes. */
  readonly slug: string;
}

/**
 * A job, made by `defineJob`. Give it to `serve()` or `createWorker()`.
 *
 * @example
 * ```ts
 * import { defineJob, type Job } from "@strait/ts";
 *
 * const job: Job<{ readonly orderId: string }, void> = defineJob(
 *   { slug: "charge-order", input: Order },
 *   async (input, ctx) => ctx.log.info(`charging ${input.orderId}`),
 * );
 * ```
 */
export interface Job<I, O> {
  /** What the job does. */
  readonly description: string | undefined;
  /** The input schema as a Standard Schema, which `serve()` checks the payload with. */
  readonly input: StandardSchemaLike<I>;
  readonly kind: "job";
  /** A name for people. */
  readonly name: string;
  /** The output schema. */
  readonly output: SchemaInput<O> | undefined;
  /**
   * Runs one call of `serve()` or `createWorker()` on an input already checked: builds the run context on the run
   * token of the call (or takes the worker's), sends heartbeats and logs, and stops when the server answers
   * `claim_lost` or `run_ended`. `serve()` and `createWorker()` call it; your code does not.
   */
  readonly run: (input: I, ctx: JobContext | RunContext) => Promise<O>;
  /** The input schema as an adapter, which `createWorker()` checks the payload with. */
  readonly schema: SchemaAdapter<I>;
  /** The slug, as Strait knows it and as `?strait_job=` names it. */
  readonly slug: string;
}

/** A job of any input and output. */
// `any` here, not `unknown`: a job's input is both read and taken, so only `any` accepts every job.
export type AnyJob = Job<any, any>;

/**
 * The handler of a job threw, rejected or failed. `cause` is what it threw.
 *
 * @example
 * ```ts
 * const failed = new HandlerFailed({ cause: new Error("card declined") });
 * ```
 */
export class HandlerFailed extends Data.TaggedError("HandlerFailed")<{
  readonly cause: unknown;
}> {}

/** Runs the handler of a job on a context. Kept out of the public type, so it names no Effect type. */
type Runner = (
  input: unknown,
  ctx: EffectRunContext
) => Effect.Effect<unknown, HandlerFailed | StraitError>;

const runners = new WeakMap<AnyJob, Runner>();

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Makes a job from its definition and a runner. Each flavor of `defineJob` calls it.
 *
 * @example
 * ```ts
 * const job = makeJob(definition, (input, ctx) => Effect.succeed(input));
 * ```
 */
export const makeJob = <I, O>(
  definition: JobDefinition<I, O>,
  run: (
    input: I,
    ctx: EffectRunContext
  ) => Effect.Effect<O, HandlerFailed | StraitError>,
  serveCall: (
    job: AnyJob,
    input: unknown,
    ctx: JobContext | RunContext
  ) => Promise<unknown>
): Job<I, O> => {
  if (!SLUG.test(definition.slug)) {
    throw straitError(
      "strait.invalid_input",
      `The job slug "${definition.slug}" is not valid: use lowercase letters, digits and single dashes`,
      { field: "slug" }
    );
  }
  const job: Job<I, O> = {
    kind: "job",
    slug: definition.slug,
    name: definition.name ?? definition.slug,
    description: definition.description,
    input: toStandardSchema(definition.input),
    schema: toSchemaAdapter(definition.input),
    output: definition.output,
    run: (input, ctx) => serveCall(job, input, ctx) as Promise<O>,
  };
  runners.set(job, run as Runner);
  return job;
};

/**
 * How an attempt ended:
 *
 * - `completed`: the handler gave `output` (encoded, ready to send as JSON).
 * - `failed`: the handler or its input failed; `retryable` is false when the input did not match its schema.
 * - `aborted`: the server answered `claim_lost` or `run_ended`; the attempt stopped and must not report a result.
 *
 * @example
 * ```ts
 * import type { JobOutcome } from "@strait/ts";
 *
 * const describe = (outcome: JobOutcome) => (outcome.kind === "failed" ? outcome.error : outcome.kind);
 * ```
 */
export type JobOutcome =
  | { readonly kind: "completed"; readonly output: unknown }
  | {
      readonly kind: "failed";
      readonly error: string;
      readonly retryable: boolean;
      readonly cause: unknown;
    }
  | { readonly kind: "aborted"; readonly reason: StraitError };

/**
 * Options of {@link runJob}.
 *
 * @example
 * ```ts
 * import type { RunJobOptions } from "@strait/ts";
 *
 * const options: RunJobOptions = { heartbeatMs: 10_000, report: true };
 * ```
 */
export interface RunJobOptions {
  /** Milliseconds between sends of the log lines. Default 1000. */
  readonly flushMs?: number | undefined;
  /** Milliseconds between heartbeats while the handler runs. Default 30000. */
  readonly heartbeatMs?: number | undefined;
  /**
   * Whether to record the outcome through the run API (`complete` or `fail`). Default false: `serve()` sends the
   * output in its answer, and the worker on its stream.
   */
  readonly report?: boolean | undefined;
}

const messageOf = (cause: unknown): string => {
  if (cause instanceof Error) {
    return cause.message;
  }
  return typeof cause === "string" ? cause : Formatter.format(cause);
};

const failedFrom = (
  cause: Cause.Cause<HandlerFailed | StraitError>
): JobOutcome => {
  const squashed = Cause.squash(cause);
  const error = squashed instanceof HandlerFailed ? squashed.cause : squashed;
  return {
    kind: "failed",
    error: messageOf(error),
    retryable: !(isStraitError(error) && error.code === "strait.invalid_input"),
    cause: error,
  };
};

/**
 * Records the outcome of an attempt, once. A second call fails with `strait.already_finished`. When the server
 * answers `conflict` or `invalid_run_status`, the result was already recorded and the call succeeds.
 */
export interface Finisher {
  readonly complete: (output: unknown) => Effect.Effect<void, StraitError>;
  readonly fail: (error: string) => Effect.Effect<void, StraitError>;
}

/**
 * Makes the {@link Finisher} of one attempt.
 *
 * @example
 * ```ts
 * const finisher = yield* makeFinisher(api);
 * yield* finisher.complete({ charged: true });
 * ```
 */
export const makeFinisher = Effect.fn("makeFinisher")(function* (
  api: RunApiShape
) {
  const finished = yield* Ref.make(false);
  const once = (
    send: Effect.Effect<void, StraitError>
  ): Effect.Effect<void, StraitError> =>
    Ref.getAndSet(finished, true).pipe(
      Effect.flatMap((already) =>
        already
          ? Effect.fail(
              straitError(
                "strait.already_finished",
                `The run ${api.runId} was already completed or failed by this attempt`
              )
            )
          : send.pipe(
              Effect.catchIf(
                (error) =>
                  error.code === "conflict" ||
                  error.code === "invalid_run_status",
                () => Effect.void
              )
            )
      )
    );
  const finisher: Finisher = {
    complete: (output) => once(api.complete(output)),
    fail: (error) => once(api.fail(error)),
  };
  return finisher;
});

const attemptOf = Effect.fn("strait.attempt")(function* (
  job: AnyJob,
  input: Effect.Effect<unknown, StraitError>,
  api: RunApiShape,
  meta: RunMeta,
  options: RunJobOptions
) {
  const run = runners.get(job);
  if (run === undefined) {
    return yield* Effect.die(
      straitError(
        "strait.invalid_input",
        `The job ${job.slug} was not made by defineJob`
      )
    );
  }
  const attempt = yield* makeAttemptGuard;
  const logs = makeLogBuffer(api, attempt);
  const ctx = makeRunContext(api, meta, attempt, logs);
  const every = (ms: number, effect: Effect.Effect<void>) =>
    Effect.forkScoped(
      Effect.forever(Effect.andThen(Effect.sleep(Duration.millis(ms)), effect))
    );

  const handler = Effect.gen(function* () {
    const output = yield* run(yield* input, ctx);
    if (job.output === undefined) {
      return output;
    }
    const encoded = yield* encodeWith(job.output, output, "output");
    return Schema.isSchema(job.output)
      ? encoded
      : yield* decodeWith(job.output, encoded, "output");
  });

  const outcome = yield* Effect.scoped(
    Effect.gen(function* () {
      yield* every(options.heartbeatMs ?? 30_000, ctx.heartbeat);
      yield* every(options.flushMs ?? 1000, logs.flush);
      const result = yield* Effect.raceFirst(
        Effect.map(Effect.exit(handler), (exit) => ({
          ended: false as const,
          exit,
        })),
        Effect.map(Deferred.await(attempt.ended), (reason) => ({
          ended: true as const,
          reason,
        }))
      );
      yield* logs.flush;
      if (result.ended) {
        return { kind: "aborted", reason: result.reason } satisfies JobOutcome;
      }
      if (yield* Deferred.isDone(attempt.ended)) {
        return {
          kind: "aborted",
          reason: yield* Deferred.await(attempt.ended),
        } satisfies JobOutcome;
      }
      return Exit.isSuccess(result.exit)
        ? ({
            kind: "completed",
            output: result.exit.value,
          } satisfies JobOutcome)
        : failedFrom(result.exit.cause);
    })
  );

  if (options.report === true && outcome.kind !== "aborted") {
    const finisher = yield* makeFinisher(api);
    const sent = yield* Effect.exit(
      outcome.kind === "completed"
        ? finisher.complete(outcome.output)
        : finisher.fail(outcome.error)
    );
    if (Exit.isFailure(sent)) {
      const error = Cause.squash(sent.cause);
      if (isEnding(error)) {
        return {
          kind: "aborted",
          reason: error,
        } satisfies JobOutcome as JobOutcome;
      }
      return yield* Effect.failCause(sent.cause);
    }
  }
  return outcome as JobOutcome;
});

/**
 * Runs one attempt of a job on an input that was already checked: runs the handler with a run context, then checks
 * the output. While the handler runs it sends a heartbeat every `heartbeatMs` and the log lines every `flushMs`. When
 * a call answers `claim_lost` or `run_ended`, the handler is stopped (its `signal` aborts) and the outcome is
 * `aborted`.
 *
 * @example
 * ```ts
 * const outcome = yield* executeAttempt(chargeOrder, { orderId: "o_1" }, api, { runId, attempt: 1 });
 * ```
 */
export const executeAttempt = Effect.fn("strait.executeAttempt")(function* (
  job: AnyJob,
  input: unknown,
  api: RunApiShape,
  meta: RunMeta,
  options: RunJobOptions = {}
) {
  return yield* attemptOf(job, Effect.succeed(input), api, meta, options);
});

/**
 * Runs one attempt of a job on a raw input: checks it against the job's schema, then runs it as
 * {@link executeAttempt} does. An input that does not match fails the attempt without a retry.
 *
 * @example
 * ```ts
 * const outcome = yield* runJob(chargeOrder, { orderId: "o_1" }, api, { runId, attempt: 1 });
 * ```
 */
export const runJob = Effect.fn("strait.runJob")(function* (
  job: AnyJob,
  rawInput: unknown,
  api: RunApiShape,
  meta: RunMeta,
  options: RunJobOptions = {}
) {
  return yield* attemptOf(
    job,
    decodeWith(job.input, rawInput, "input"),
    api,
    meta,
    options
  );
});
