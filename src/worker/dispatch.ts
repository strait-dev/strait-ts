import { Duration, Effect, Result } from "effect";

import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext } from "../authoring/job";
import type { SchemaAdapter } from "../authoring/types";
import type { ErrorContext } from "../errors";
import { TaskRunError } from "../errors";
import { verifyWebhookSignatureWithTimestamp } from "../node/webhooks";
import type { WorkerTracingHooks } from "./tracing";
import { withSpan } from "./tracing";
import type {
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerTransport,
} from "./types";

/** Default 5-minute replay window for worker HMAC verification. */
const WORKER_REPLAY_WINDOW_SECS = 5 * 60;

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

/** Same JWT-shape regex used by the serve handler. */
const RUN_TOKEN_PATTERN =
  /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*$/u;

/** Lower bound on `tsSeconds` (~Sep 2001) to catch obvious garbage. */
const MIN_REASONABLE_TS_SECONDS = 1_000_000_000;

export type DispatcherSecurityOptions = {
  /**
   * HMAC secret used to verify each `task_assignment`. When set, every
   * assignment must carry a valid `hmacSignature`/`hmacTimestamp`; failed
   * verifications are reported back as `signature_invalid` and never
   * reach the user's `run` handler.
   */
  readonly taskSigningSecret?: string | undefined;
};

/**
 * Decodes the `run_id` claim from a JWT-shaped string without verifying
 * the signature. Returns `undefined` when the input is not a valid JWT
 * or the claim is missing — verification of the signature is the
 * server's responsibility; the worker only checks that the claim
 * matches the assignment's `runId`.
 */
const extractRunIdClaim = (jwt: string): string | undefined => {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    return;
  }
  try {
    const payload = parts[1] ?? "";
    const padded = payload.padEnd(
      payload.length + ((4 - (payload.length % 4)) % 4),
      "="
    );
    const json = Buffer.from(padded, "base64").toString("utf-8");
    const claims = JSON.parse(json) as Record<string, unknown>;
    const raw = claims.run_id;
    return typeof raw === "string" ? raw : undefined;
  } catch {
    // Best effort: ignore.
  }
};

/**
 * Worker-side job definition. Mirrors `ServeJob` — any object returned
 * by `defineJob()` works. Hand-written jobs can supply the payload
 * type explicitly: `WorkerJob<{ sku: string }>`.
 *
 * @typeParam TPayload - Type of the parsed task payload after schema
 *   validation. Defaults to `unknown`.
 * @typeParam TOutput - Type returned by `run`. Defaults to `unknown`.
 */
export type WorkerJob<TPayload = unknown, TOutput = unknown> = {
  readonly slug: string;
  readonly run?: (
    payload: TPayload,
    ctx: RunContext
  ) => Promise<TOutput> | TOutput;
  readonly schema?: SchemaAdapter<TPayload> | undefined;
};

/**
 * Type-erased {@link WorkerJob} used as the array element type when
 * constructing a worker. Variance rules force `any` for heterogeneous
 * collections; the dispatcher validates each payload through `schema`
 * before invoking `run`.
 */
export type AnyWorkerJob = WorkerJob<any, any>;

/**
 * Per-task handle. Tracks the {@link AbortController} for cancellation
 * and the underlying promise so the worker can wait on drain.
 */
export type TaskHandle = {
  readonly runId: string;
  /** Server-assigned assignment id, echoed back on reconnect snapshots. */
  readonly assignmentId: string;
  /** Server-assigned delivery attempt, echoed back on reconnect snapshots. */
  readonly attempt: number;
  readonly controller: AbortController;
  readonly promise: Promise<void>;
};

const decodePayload = (payloadJson: Uint8Array): unknown => {
  if (payloadJson.length === 0) {
    return null;
  }
  return JSON.parse(TEXT_DECODER.decode(payloadJson));
};

const encodeOutput = (output: unknown): Uint8Array =>
  TEXT_ENCODER.encode(JSON.stringify(output ?? null));

const buildResultMessage = (result: TaskResult): WorkerMessage => ({
  kind: "task_result",
  value: result,
});

type PreflightOk = {
  readonly job: AnyWorkerJob & {
    readonly run: NonNullable<AnyWorkerJob["run"]>;
  };
  readonly payload: unknown;
};

/** Tagged failure used while running the preflight Effect pipeline. */
type PreflightFail = {
  readonly _tag: "PreflightFail";
  readonly message: string;
};

const preflightFail = (message: string): PreflightFail => ({
  _tag: "PreflightFail",
  message,
});

const verifyHmacE = (
  assignment: TaskAssignment,
  secret: string
): Effect.Effect<void, PreflightFail> =>
  Effect.suspend(() => {
    const tsSeconds = Number(assignment.hmacTimestamp);
    const hasFields =
      Boolean(assignment.hmacSignature) &&
      Boolean(assignment.hmacTimestamp) &&
      Number.isFinite(tsSeconds);
    if (!hasFields || tsSeconds < MIN_REASONABLE_TS_SECONDS) {
      return Effect.fail(
        preflightFail("signature_invalid: missing or malformed")
      );
    }
    const skewSeconds = Math.abs(Date.now() / 1000 - tsSeconds);
    if (skewSeconds > WORKER_REPLAY_WINDOW_SECS) {
      return Effect.fail(
        preflightFail("signature_invalid: replay window exceeded")
      );
    }
    const isValid = verifyWebhookSignatureWithTimestamp(
      assignment.hmacTimestamp,
      Buffer.from(assignment.payloadJson),
      assignment.hmacSignature,
      secret
    );
    return isValid
      ? Effect.void
      : Effect.fail(preflightFail("signature_invalid"));
  });

const verifyRunTokenE = (
  assignment: TaskAssignment
): Effect.Effect<void, PreflightFail> =>
  Effect.suspend(() => {
    if (!RUN_TOKEN_PATTERN.test(assignment.runTokenJwt)) {
      return Effect.fail(preflightFail("malformed_run_token"));
    }
    const claimedRunId = extractRunIdClaim(assignment.runTokenJwt);
    if (claimedRunId !== undefined && claimedRunId !== assignment.runId) {
      return Effect.fail(preflightFail("run_token_run_id_mismatch"));
    }
    return Effect.void;
  });

const parsePayloadE = (
  assignment: TaskAssignment,
  schema: SchemaAdapter<unknown> | undefined
): Effect.Effect<unknown, PreflightFail> =>
  Effect.tryPromise({
    try: async () => {
      const decoded = decodePayload(assignment.payloadJson);
      return schema ? await schema.parse(decoded) : decoded;
    },
    catch: (error) =>
      preflightFail(
        error instanceof Error
          ? `payload parse failed: ${error.message}`
          : "payload parse failed"
      ),
  });

const preflightE = (
  assignment: TaskAssignment,
  jobs: ReadonlyMap<string, AnyWorkerJob>,
  security: DispatcherSecurityOptions | undefined
): Effect.Effect<PreflightOk, PreflightFail> =>
  Effect.gen(function* () {
    if (security?.taskSigningSecret) {
      yield* verifyHmacE(assignment, security.taskSigningSecret);
    }
    yield* verifyRunTokenE(assignment);
    const job = jobs.get(assignment.jobSlug);
    if (!job?.run) {
      return yield* Effect.fail(
        preflightFail(
          `no handler registered for job slug "${assignment.jobSlug}"`
        )
      );
    }
    const payload = yield* parsePayloadE(assignment, job.schema);
    return { job: job as PreflightOk["job"], payload };
  });

/**
 * Builds the dispatcher closure for a worker. Each call to the returned
 * function processes one {@link TaskAssignment}: validates the payload,
 * constructs a JWT-scoped {@link RunContext}, runs the job handler, and
 * sends a {@link TaskResult} back through the transport.
 *
 * Internally the pipeline is an `Effect.gen` program: preflight checks
 * run as typed effects, the user-supplied `run` handler is wrapped in
 * `Effect.tryPromise` with `Effect.timeoutFail` enforcing the
 * server-supplied `timeoutSecs` budget, and the boundary returns a plain
 * Promise so the worker client surface stays unchanged.
 *
 * @param jobs - Job definitions indexed by slug.
 * @param clientFactory - Builds a per-run scoped Strait client from the
 *   assignment's `runTokenJwt`.
 * @param transport - The duplex worker stream used to push results.
 */
export const createDispatcher =
  (
    jobs: ReadonlyMap<string, AnyWorkerJob>,
    clientFactory: (runTokenJwt: string) => StraitClientLike,
    transport: WorkerTransport,
    tracing?: WorkerTracingHooks,
    security?: DispatcherSecurityOptions,
    onError?: (error: unknown, ctx: ErrorContext) => void,
    onTaskResult?: (result: TaskResult) => void
  ): ((assignment: TaskAssignment) => TaskHandle) =>
  (assignment: TaskAssignment): TaskHandle => {
    const controller = new AbortController();
    const startedAt = Date.now();

    const reportError = (
      error: unknown,
      phase: ErrorContext["phase"]
    ): void => {
      try {
        onError?.(error, {
          source: "worker",
          phase,
          runId: assignment.runId,
          jobSlug: assignment.jobSlug,
          attempt: assignment.attempt || 1,
        });
      } catch {
        // onError must never break dispatch.
      }
    };

    const sendResult = (result: TaskResult): Effect.Effect<void> =>
      Effect.promise(() => transport.send(buildResultMessage(result))).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            try {
              onTaskResult?.(result);
            } catch {
              // onTaskResult must never break dispatch.
            }
          })
        )
      );

    const dispatchEffect = Effect.gen(function* () {
      const preflight = yield* preflightE(assignment, jobs, security).pipe(
        Effect.result
      );
      if (Result.isFailure(preflight)) {
        const { message } = preflight.failure;
        yield* Effect.sync(() => reportError(new Error(message), "preflight"));
        yield* sendResult({
          runId: assignment.runId,
          status: "failed",
          errorMessage: message,
          durationMs: Date.now() - startedAt,
          assignmentId: assignment.assignmentId,
          attempt: assignment.attempt,
        });
        return;
      }

      const { job, payload } = preflight.success;
      const scopedClient = clientFactory(assignment.runTokenJwt);
      const ctx = createRunContextFromClient(scopedClient, assignment.runId, {
        attempt: assignment.attempt || 1,
        signal: controller.signal,
      });

      const runE = Effect.tryPromise({
        try: () => Promise.resolve(job.run(payload, ctx)),
        catch: (error) =>
          new TaskRunError({
            message: "task execution failed",
            cause: error,
          }),
      });

      // `Effect.timeoutOrElse` enforces the server-supplied deadline.
      // `timeoutSecs <= 0` means "no timeout" — match prior behavior.
      const runWithTimeout =
        assignment.timeoutSecs > 0
          ? runE.pipe(
              Effect.timeoutOrElse({
                duration: Duration.seconds(assignment.timeoutSecs),
                orElse: () =>
                  Effect.fail(
                    new TaskRunError({
                      message: "task execution timed out",
                      timedOut: true,
                    })
                  ),
              })
            )
          : runE;

      const outcome = yield* runWithTimeout.pipe(Effect.result);

      if (Result.isFailure(outcome)) {
        const err = outcome.failure;
        // On timeout, signal the user-supplied AbortController so any
        // in-flight work tied to `ctx.signal` can unwind.
        if (err.timedOut) {
          yield* Effect.sync(() => controller.abort());
        }
        // Surface the underlying cause to user observers — never the
        // wrapped sentinel — so Sentry/log handlers see the real error.
        const raw = err.timedOut ? err : (err.cause ?? err);
        yield* Effect.sync(() => reportError(raw, "execution"));
        yield* sendResult({
          runId: assignment.runId,
          status: "failed",
          errorMessage: "task execution failed",
          durationMs: Date.now() - startedAt,
          assignmentId: assignment.assignmentId,
          attempt: assignment.attempt,
        });
        return;
      }

      yield* sendResult({
        runId: assignment.runId,
        status: "success",
        outputJson: encodeOutput(outcome.success),
        durationMs: Date.now() - startedAt,
        assignmentId: assignment.assignmentId,
        attempt: assignment.attempt,
      });
    });

    const promise = withSpan(
      tracing,
      "strait.worker.task",
      {
        "worker.run_id": assignment.runId,
        "worker.job_slug": assignment.jobSlug,
        "worker.queue": assignment.queue,
      },
      () => Effect.runPromise(dispatchEffect)
    ).then(
      () => undefined,
      () => undefined
    );

    return {
      runId: assignment.runId,
      assignmentId: assignment.assignmentId,
      attempt: assignment.attempt,
      controller,
      promise,
    };
  };
