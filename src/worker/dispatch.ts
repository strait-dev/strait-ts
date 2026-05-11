import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import type { ErrorContext } from "../errors";
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext } from "../authoring/job";
import type { SchemaAdapter } from "../authoring/types";
import { verifyWebhookSignatureWithTimestamp } from "../node/webhooks";
import { type WorkerTracingHooks, withSpan } from "./tracing";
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
const RUN_TOKEN_PATTERN = /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*$/;

/** Lower bound on `tsSeconds` (~Sep 2001) to catch obvious garbage. */
const MIN_REASONABLE_TS_SECONDS = 1_000_000_000;

export type DispatcherSecurityOptions = {
  /**
   * HMAC secret used to verify each `task_assignment`. When set, every
   * assignment must carry a valid `hmacSignature`/`hmacTimestamp`; failed
   * verifications are reported back as `signature_invalid` and never
   * reach the user's `run` handler.
   */
  readonly taskSigningSecret?: string;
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
    return;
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
  readonly schema?: SchemaAdapter<TPayload>;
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
  readonly controller: AbortController;
  readonly promise: Promise<void>;
};

const decodePayload = (payloadJson: Uint8Array): unknown => {
  if (payloadJson.length === 0) {
    return null;
  }
  return JSON.parse(TEXT_DECODER.decode(payloadJson));
};

type VerificationOk = { readonly ok: true };
type VerificationFail = { readonly ok: false; readonly errorMessage: string };
type VerificationResult = VerificationOk | VerificationFail;

const OK: VerificationOk = { ok: true };
const fail = (errorMessage: string): VerificationFail => ({
  ok: false,
  errorMessage,
});

const verifyAssignmentHmac = (
  assignment: TaskAssignment,
  secret: string
): VerificationResult => {
  const tsSeconds = Number(assignment.hmacTimestamp);
  const hasFields =
    Boolean(assignment.hmacSignature) &&
    Boolean(assignment.hmacTimestamp) &&
    Number.isFinite(tsSeconds);
  if (!hasFields || tsSeconds < MIN_REASONABLE_TS_SECONDS) {
    return fail("signature_invalid: missing or malformed");
  }
  const skewSeconds = Math.abs(Date.now() / 1000 - tsSeconds);
  if (skewSeconds > WORKER_REPLAY_WINDOW_SECS) {
    return fail("signature_invalid: replay window exceeded");
  }
  const isValid = verifyWebhookSignatureWithTimestamp(
    assignment.hmacTimestamp,
    Buffer.from(assignment.payloadJson),
    assignment.hmacSignature,
    secret
  );
  return isValid ? OK : fail("signature_invalid");
};

const verifyAssignmentRunToken = (
  assignment: TaskAssignment
): VerificationResult => {
  if (!RUN_TOKEN_PATTERN.test(assignment.runTokenJwt)) {
    return fail("malformed_run_token");
  }
  const claimedRunId = extractRunIdClaim(assignment.runTokenJwt);
  if (claimedRunId !== undefined && claimedRunId !== assignment.runId) {
    return fail("run_token_run_id_mismatch");
  }
  return OK;
};

const parseAssignmentPayload = async (
  assignment: TaskAssignment,
  schema: SchemaAdapter<unknown> | undefined
): Promise<{ ok: true; payload: unknown } | VerificationFail> => {
  try {
    const decoded = decodePayload(assignment.payloadJson);
    const payload = schema ? await schema.parse(decoded) : decoded;
    return { ok: true, payload };
  } catch (error) {
    return fail(
      error instanceof Error
        ? `payload parse failed: ${error.message}`
        : "payload parse failed"
    );
  }
};

type PreflightOk = {
  readonly ok: true;
  readonly job: AnyWorkerJob & { readonly run: NonNullable<AnyWorkerJob["run"]> };
  readonly payload: unknown;
};

const preflightAssignment = async (
  assignment: TaskAssignment,
  jobs: ReadonlyMap<string, AnyWorkerJob>,
  security: DispatcherSecurityOptions | undefined
): Promise<PreflightOk | VerificationFail> => {
  if (security?.taskSigningSecret) {
    const hmacResult = verifyAssignmentHmac(
      assignment,
      security.taskSigningSecret
    );
    if (!hmacResult.ok) {
      return hmacResult;
    }
  }
  const tokenResult = verifyAssignmentRunToken(assignment);
  if (!tokenResult.ok) {
    return tokenResult;
  }
  const job = jobs.get(assignment.jobSlug);
  if (!job?.run) {
    return fail(
      `no handler registered for job slug "${assignment.jobSlug}"`
    );
  }
  const parsed = await parseAssignmentPayload(assignment, job.schema);
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    job: job as PreflightOk["job"],
    payload: parsed.payload,
  };
};

const encodeOutput = (output: unknown): Uint8Array =>
  TEXT_ENCODER.encode(JSON.stringify(output ?? null));

const buildResultMessage = (result: TaskResult): WorkerMessage => ({
  kind: "task_result",
  value: result,
});

/**
 * Builds the dispatcher closure for a worker. Each call to the returned
 * function processes one {@link TaskAssignment}: validates the payload,
 * constructs a JWT-scoped {@link RunContext}, runs the job handler, and
 * sends a {@link TaskResult} back through the transport.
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
    onError?: (error: unknown, ctx: ErrorContext) => void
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
          attempt: 1,
        });
      } catch {
        // onError must never break dispatch.
      }
    };

    const failAssignment = async (errorMessage: string): Promise<void> => {
      await transport.send(
        buildResultMessage({
          runId: assignment.runId,
          status: "failed",
          errorMessage,
          durationMs: Date.now() - startedAt,
        })
      );
    };

    const promise = withSpan(
      tracing,
      "strait.worker.task",
      {
        "worker.run_id": assignment.runId,
        "worker.job_slug": assignment.jobSlug,
        "worker.queue": assignment.queue,
      },
      async () => {
        const preflight = await preflightAssignment(assignment, jobs, security);
        if (!preflight.ok) {
          reportError(new Error(preflight.errorMessage), "preflight");
          await failAssignment(preflight.errorMessage);
          return;
        }

        const scopedClient = clientFactory(assignment.runTokenJwt);
        const ctx = createRunContextFromClient(scopedClient, assignment.runId, {
          attempt: 1,
          signal: controller.signal,
        });

        try {
          const output = await preflight.job.run(preflight.payload, ctx);
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "success",
              outputJson: encodeOutput(output),
              durationMs: Date.now() - startedAt,
            })
          );
        } catch (error) {
          reportError(error, "execution");
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "failed",
              // Wire payload is sanitized; the raw cause is routed to
              // `onError` so callers (Sentry, logging) can capture it
              // without leaking implementation details to the control
              // plane / other consumers of `TaskResult`.
              errorMessage: "task execution failed",
              durationMs: Date.now() - startedAt,
            })
          );
          throw error;
        }
      }
    ).then(
      () => undefined,
      () => undefined
    );

    return { runId: assignment.runId, controller, promise };
  };
