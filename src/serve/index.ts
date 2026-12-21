// biome-ignore-all lint/style/noExcessiveClassesPerFile: two private failure tags; PR 4 rewrites this module
import { Data, Duration, Effect, Result } from "effect";

import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext, TraceContext } from "../authoring/job";
import type { SchemaAdapter } from "../authoring/types";
import type { ErrorContext } from "../errors";
import { ReplayWindowError, SignatureError } from "../errors";
import {
  parseStraitSignatureHeader,
  verifyWebhookSignatureWithTimestamp,
} from "../node/webhooks";
import { runWithExtractedContext } from "./internal/trace";

/** A user-supplied schema or handler threw or rejected; `cause` is the raw value. */
class UserCodeFailure extends Data.TaggedError("UserCodeFailure")<{
  readonly cause: unknown;
}> {}

/** The handler ran past `executionTimeoutMs`. */
class ExecutionTimeout extends Data.TaggedError("ExecutionTimeout") {}

/** Header names the Strait server stamps on each push delivery. */
const HEADERS = {
  runId: "x-run-id",
  jobId: "x-job-id",
  jobSlug: "x-job-slug",
  attempt: "x-attempt",
  runToken: "x-run-token",
  previousError: "x-previous-error",
  lastCheckpoint: "x-last-checkpoint",
  checkpointAt: "x-checkpoint-at",
  secretPrefix: "x-secret-",
  traceparent: "traceparent",
  tracestate: "tracestate",
  sentryTrace: "sentry-trace",
  baggage: "baggage",
} as const;

/** Default 5-minute replay window per the orchestration-only spec. */
const DEFAULT_REPLAY_WINDOW_SECS = 5 * 60;

/** Cap on signature/timestamp header length (defence against trivial DoS). */
const SIGNATURE_HEADER_MAX_LENGTH = 512;

/** Cap on the parsed `X-Attempt` value. */
const MAX_ATTEMPT = 1_000_000;

/** JWT shape: three base64url segments separated by `.`. */
const RUN_TOKEN_PATTERN =
  /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*$/u;

/** Lower bound on `tsSeconds` (~Sep 2001) to catch obvious garbage. */
const MIN_REASONABLE_TS_SECONDS = 1_000_000_000;
/** Upper bound on future skew: now + 1 day. */
const MAX_FUTURE_TS_SKEW_SECONDS = 86_400;

/**
 * A job definition compatible with the serve handler.
 *
 * Any object returned by `defineJob()` satisfies this interface — pass
 * job definitions directly to `createServeHandler`. Hand-written jobs
 * can supply the payload type explicitly: `ServeJob<{ sku: string }>`.
 *
 * @typeParam TPayload - Type of the parsed webhook payload after schema
 *   validation. Defaults to `unknown` for safety in hand-written code.
 * @typeParam TOutput - Type returned by `run` (and surfaced to lifecycle
 *   hooks). Defaults to `unknown`.
 */
export type ServeJob<TPayload = unknown, TOutput = unknown> = {
  readonly slug: string;
  /**
   * Server-assigned job id, when known (e.g. after `register()` in this
   * process). Used to route by `X-Job-ID` when the server has not yet
   * shipped `X-Job-Slug`.
   */
  readonly jobId?: string | undefined;
  readonly run?: (
    payload: TPayload,
    ctx: RunContext
  ) => Promise<TOutput> | TOutput;
  readonly schema?: SchemaAdapter<TPayload> | undefined;
  readonly onSuccess?: (context: {
    readonly payload: TPayload;
    readonly output: TOutput;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onFailure?: (context: {
    readonly payload: TPayload;
    readonly error: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onStart?: (context: {
    readonly payload: TPayload;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
};

/**
 * Type-erased {@link ServeJob} used as the array element type inside
 * {@link ServeHandlerOptions.jobs}. Variance rules make a heterogeneous
 * collection of typed jobs only assignable through `any` — the runtime
 * validates each payload through `schema` before invoking `run`.
 */
export type AnyServeJob = ServeJob<any, any>;

/**
 * Configuration for {@link createServeHandler}.
 */
export type ServeHandlerOptions = {
  /** Job definitions the handler can execute. */
  readonly jobs: readonly AnyServeJob[];
  /**
   * Optional explicit map of server job id -> registered job slug. Lets
   * multi-job endpoints route by `X-Job-ID` even when the jobs were
   * registered in a different process (so their ids are not known
   * in-process), until the server ships `X-Job-Slug`.
   */
  readonly jobIds?: Readonly<Record<string, string>> | undefined;
  /**
   * HMAC signing secret for webhook verification. Required: pass the
   * secret string for production, or pass `false` to explicitly opt out
   * (local dev only — never set in production).
   *
   * When a string, all requests must carry both a valid signature header
   * and a recent timestamp header (default `X-Strait-Timestamp`).
   */
  readonly signingSecret: string | false;
  /**
   * Name of the HTTP header carrying the HMAC signature.
   *
   * @default "x-strait-signature"
   */
  readonly signatureHeader?: string | undefined;
  /**
   * Name of the HTTP header carrying the unix-seconds timestamp used in
   * `${timestamp}.${body}` HMAC signing.
   *
   * @default "x-strait-timestamp"
   */
  readonly timestampHeader?: string | undefined;
  /**
   * Maximum allowed clock skew (in seconds) between the producer's
   * timestamp and the handler's local clock. Requests outside the window
   * are rejected with {@link ReplayWindowError}.
   *
   * @default 300 (5 minutes)
   */
  readonly replayWindowSecs?: number | undefined;
  /**
   * Called when an unhandled error occurs during the handler pipeline.
   *
   * Receives the raw error plus an {@link ErrorContext} describing where
   * in the lifecycle the failure happened. The legacy single-argument
   * shape is still accepted — callbacks that only declare `(error)` work
   * unchanged.
   */
  readonly onError?: ((error: unknown, ctx?: ErrorContext) => void) | undefined;
  /**
   * Optional Strait SDK client used to build a fully-wired
   * {@link RunContext} for each invocation. Pass this when the same client
   * (with org-level credentials) should service every run.
   */
  readonly client?: StraitClientLike | undefined;
  /**
   * Optional factory invoked when the inbound webhook body carries
   * `run_token_jwt`. Lets the handler build a per-run, JWT-scoped client
   * so `ctx.checkpoint`/`ctx.heartbeat`/etc. authorise as the run.
   *
   * Takes precedence over {@link client} when both are configured and the
   * webhook body contains a token. Falls back to {@link client} when no
   * token is present.
   */
  readonly clientFactory?:
    | ((runTokenJwt: string) => StraitClientLike)
    | undefined;
  /**
   * Maximum inbound body size in bytes. Bodies larger than this are
   * rejected with a 413. Defaults to 1 MiB.
   *
   * @default 1_048_576
   */
  readonly maxBodyBytes?: number | undefined;
  /**
   * Optional per-request budget for the job's `run` handler (plus the
   * surrounding `onStart`/`onSuccess` hooks). When the budget elapses
   * the handler returns 504 Gateway Timeout, fires `onError` with the
   * synthetic timeout error, and the wire payload is sanitized. When
   * unset (the default), no Effect-level timeout is enforced.
   */
  readonly executionTimeoutMs?: number | undefined;
};

/**
 * Framework-agnostic HTTP request shape.
 *
 * Framework adapters (Hono, Express, Next.js, etc.) convert their native
 * request objects to this shape before passing to the serve handler.
 */
export type ServeRequest = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body: string | Buffer;
};

/**
 * Framework-agnostic HTTP response shape.
 *
 * Framework adapters convert this back to their native response format.
 */
export type ServeResponse = {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
};

/**
 * Run metadata extracted from the inbound webhook headers.
 *
 * The Strait API dispatches webhooks with the user payload as the raw body
 * and the run metadata in HTTP headers (`X-Run-ID`, `X-Job-ID`,
 * `X-Attempt`, `X-Run-Token`, and — once the server ships it — `X-Job-Slug`).
 */
type RunMetadata = {
  readonly runId: string;
  readonly jobId: string | undefined;
  readonly jobSlug: string | undefined;
  readonly attempt: number;
  readonly runTokenJwt: string | undefined;
  readonly secrets: Readonly<Record<string, string>> | undefined;
  readonly previousError: string | undefined;
  readonly lastCheckpoint: Record<string, unknown> | undefined;
  readonly lastCheckpointAt: string | undefined;
  readonly trace: TraceContext | undefined;
};

/**
 * Collects `X-Secret-*` headers into a name->value map, stripping the
 * prefix. HTTP header names are case-insensitive, so keys are surfaced as
 * received (adapters lowercase them). Returns undefined when none present.
 */
const extractSecrets = (
  headers: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> | undefined => {
  let out: Record<string, string> | undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (
      value !== undefined &&
      key.toLowerCase().startsWith(HEADERS.secretPrefix)
    ) {
      const name = key.slice(HEADERS.secretPrefix.length);
      if (name.length > 0) {
        out ??= {};
        out[name] = value;
      }
    }
  }
  return out;
};

/** Parses the `X-Last-Checkpoint` JSON header, ignoring malformed values. */
const parseLastCheckpoint = (
  raw: string | undefined
): Record<string, unknown> | undefined => {
  if (!raw) {
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    // Best effort: ignore.
  }
};

/** Builds an inbound {@link TraceContext} from the trace headers, if any. */
const extractTrace = (
  headers: Readonly<Record<string, string | undefined>>
): TraceContext | undefined => {
  const traceparent = headers[HEADERS.traceparent];
  const tracestate = headers[HEADERS.tracestate];
  const sentryTrace = headers[HEADERS.sentryTrace];
  const baggage = headers[HEADERS.baggage];
  if (!(traceparent || tracestate || sentryTrace || baggage)) {
    return;
  }
  return { traceparent, tracestate, sentryTrace, baggage };
};

const jsonResponse = (
  status: number,
  body: Record<string, unknown>
): ServeResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const errorToJson = (
  err: ReplayWindowError | SignatureError
): Record<string, unknown> => ({
  error: err.message,
  _tag: err._tag,
  ...(err._tag === "SignatureError" ? { reason: err.reason } : {}),
  ...(err._tag === "ReplayWindowError"
    ? {
        skewSeconds: Math.round(err.skewSeconds),
        maxSkewSeconds: err.maxSkewSeconds,
      }
    : {}),
});

/**
 * Builds a no-op {@link RunContext} used as the fallback when no client is
 * passed to {@link createServeHandler}. All logger, checkpoint, progress, and
 * heartbeat calls are silently dropped, and the optional lifecycle methods
 * (`saveOutput`, `state`, `memory`, ...) are absent. Pass a `client` to
 * {@link createServeHandler} for full observability.
 */
const createMinimalRunContext = (meta: RunMetadata): RunContext => ({
  runId: meta.runId,
  attempt: meta.attempt,
  signal: new AbortController().signal,
  logger: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  },
  checkpoint: () => Promise.resolve(),
  reportProgress: () => Promise.resolve(),
  heartbeat: () => Promise.resolve(),
  ...(meta.secrets ? { secrets: meta.secrets } : {}),
  ...(meta.previousError === undefined
    ? {}
    : { previousError: meta.previousError }),
  ...(meta.lastCheckpoint === undefined
    ? {}
    : { lastCheckpoint: meta.lastCheckpoint }),
  ...(meta.lastCheckpointAt === undefined
    ? {}
    : { lastCheckpointAt: meta.lastCheckpointAt }),
  ...(meta.trace ? { trace: meta.trace } : {}),
});

type SignatureCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly response: ServeResponse };

/**
 * Verifies the HMAC signature + timestamp of an inbound push request.
 *
 * The raw signature header is parsed via {@link parseStraitSignatureHeader}
 * (handles `v1=<hex>`, `t=,d=,v1=`, and bare hex); a malformed header is
 * treated as a signature failure rather than letting raw bytes reach the
 * HMAC compare.
 */
const verifySignedRequest = (
  request: ServeRequest,
  options: {
    readonly signatureHeader: string;
    readonly timestampHeader: string;
  } & {
    readonly signingSecret: string;
    readonly replayWindowSecs: number;
  }
): SignatureCheck => {
  const signature = request.headers[options.signatureHeader];
  if (!signature) {
    const err = new SignatureError({
      message: `missing ${options.signatureHeader} header`,
      reason: "missing",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  if (signature.length > SIGNATURE_HEADER_MAX_LENGTH) {
    const err = new SignatureError({
      message: `${options.signatureHeader} header exceeds maximum length`,
      reason: "malformed",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const timestamp = request.headers[options.timestampHeader];
  if (!timestamp) {
    const err = new SignatureError({
      message: `missing ${options.timestampHeader} header`,
      reason: "missing",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  if (timestamp.length > SIGNATURE_HEADER_MAX_LENGTH) {
    const err = new SignatureError({
      message: `${options.timestampHeader} header exceeds maximum length`,
      reason: "malformed",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const tsSeconds = Number(timestamp);
  const nowSeconds = Date.now() / 1000;
  if (
    !Number.isFinite(tsSeconds) ||
    tsSeconds < MIN_REASONABLE_TS_SECONDS ||
    tsSeconds > nowSeconds + MAX_FUTURE_TS_SKEW_SECONDS
  ) {
    const err = new SignatureError({
      message: `malformed ${options.timestampHeader} header`,
      reason: "malformed",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const skewSeconds = Math.abs(nowSeconds - tsSeconds);
  if (skewSeconds > options.replayWindowSecs) {
    const err = new ReplayWindowError({
      message: `timestamp skew ${skewSeconds.toFixed(0)}s exceeds window ${options.replayWindowSecs}s`,
      skewSeconds,
      maxSkewSeconds: options.replayWindowSecs,
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const parsedSignature = parseStraitSignatureHeader(signature).signature;
  if (parsedSignature === null) {
    const err = new SignatureError({
      message: `malformed ${options.signatureHeader} header`,
      reason: "malformed",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const isValid = verifyWebhookSignatureWithTimestamp(
    timestamp,
    request.body,
    parsedSignature,
    options.signingSecret
  );

  if (!isValid) {
    const err = new SignatureError({
      message: "invalid signature",
      reason: "invalid",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  return { ok: true };
};

const buildRunContext = (
  options: ServeHandlerOptions,
  meta: RunMetadata
): RunContext => {
  const { runId, runTokenJwt, attempt } = meta;
  const extras = {
    attempt,
    secrets: meta.secrets,
    previousError: meta.previousError,
    lastCheckpoint: meta.lastCheckpoint,
    lastCheckpointAt: meta.lastCheckpointAt,
    trace: meta.trace,
  };

  if (runTokenJwt && options.clientFactory) {
    const scoped = options.clientFactory(runTokenJwt);
    return createRunContextFromClient(scoped, runId, extras);
  }

  if (options.client) {
    return createRunContextFromClient(options.client, runId, extras);
  }

  return createMinimalRunContext(meta);
};

type JobLookupResult =
  | { readonly ok: true; readonly job: AnyServeJob }
  | { readonly ok: false; readonly status: number; readonly error: string };

/**
 * Selects which {@link AnyServeJob} should handle a request.
 *
 * Routing precedence:
 *   1. If the server supplies `X-Job-Slug`, look up by slug.
 *   2. Else, if it supplies `X-Job-ID`, route by id — first via a job
 *      registered in this process (so its server id is known), then via the
 *      caller-supplied `jobIds` (id -> slug) map for multi-process deploys.
 *   3. Else fall back to the single-job-per-endpoint convention.
 *   4. If none match, refuse with 400/404.
 *
 * The slug header is the long-term contract. The id fallbacks unblock
 * multi-job endpoints today; multi-process deployments without a `jobIds`
 * map still need the server to ship `X-Job-Slug`.
 */
const lookupJob = (
  jobs: readonly AnyServeJob[],
  jobsBySlug: ReadonlyMap<string, AnyServeJob>,
  slugHeader: string | undefined,
  jobIdHeader: string | undefined,
  jobIds: Readonly<Record<string, string>> | undefined
): JobLookupResult => {
  if (slugHeader !== undefined) {
    const job = jobsBySlug.get(slugHeader);
    if (!job) {
      return {
        ok: false,
        status: 404,
        error: "Unknown job slug",
      };
    }
    return { ok: true, job };
  }

  if (jobIdHeader !== undefined) {
    const byId = jobs.find((j) => j.jobId === jobIdHeader);
    if (byId) {
      return { ok: true, job: byId };
    }
    const mappedSlug = jobIds?.[jobIdHeader];
    const byMappedSlug =
      mappedSlug === undefined ? undefined : jobsBySlug.get(mappedSlug);
    if (byMappedSlug) {
      return { ok: true, job: byMappedSlug };
    }
  }

  if (jobs.length === 1) {
    return { ok: true, job: jobs[0] as AnyServeJob };
  }

  return {
    ok: false,
    status: 400,
    error:
      "Cannot route request: server did not send X-Job-Slug, and X-Job-ID did not match a job registered in this process. Register the job in this process or have the server send X-Job-Slug.",
  };
};

/**
 * Builds a stable, value-free summary of a thrown payload-validation
 * error. We never echo received values back to the caller — only the
 * field paths and the error class name.
 */
const summarizeValidationError = (err: unknown): Record<string, unknown> => {
  const name =
    err instanceof Error && err.constructor?.name
      ? err.constructor.name
      : "ValidationError";
  // Zod / Effect Schema commonly expose an `issues` array with `path` arrays.
  const maybeIssues = (err as { issues?: unknown | undefined }).issues;
  if (Array.isArray(maybeIssues)) {
    const paths: string[] = [];
    for (const issue of maybeIssues) {
      if (issue && typeof issue === "object") {
        const { path } = issue as { path?: unknown | undefined };
        if (Array.isArray(path)) {
          paths.push(path.map((seg) => String(seg)).join("."));
        }
      }
    }
    if (paths.length > 0) {
      return { name, fields: paths };
    }
  }
  return { name };
};

/**
 * Creates a framework-agnostic HTTP handler that receives webhooks from
 * the Strait API, verifies HMAC signatures (over `${timestamp}.${body}`)
 * with a replay-window check, matches job slugs to registered
 * definitions, and executes them.
 *
 * Pass `client` to wire jobs to a fully-functional {@link RunContext} for
 * every invocation. Pass `clientFactory` to build a per-run, JWT-scoped
 * client whenever the webhook body carries `run_token_jwt`.
 *
 * `signingSecret` is required at construction time. Pass the secret for
 * production; pass `false` to explicitly opt out (local dev only).
 *
 * @param options - Handler configuration.
 * @returns An async function that processes a {@link ServeRequest} and
 *   returns a {@link ServeResponse}.
 */
export const createServeHandler = (
  options: ServeHandlerOptions
): ((request: ServeRequest) => Promise<ServeResponse>) => {
  if (
    options.signingSecret !== false &&
    (typeof options.signingSecret !== "string" ||
      options.signingSecret.length === 0)
  ) {
    throw new Error(
      "createServeHandler: signingSecret is required. Pass the HMAC secret string, or pass `false` to explicitly opt out (local dev only)."
    );
  }

  const jobsBySlug = new Map(options.jobs.map((j) => [j.slug, j]));
  const signatureHeader = options.signatureHeader ?? "x-strait-signature";
  const timestampHeader = options.timestampHeader ?? "x-strait-timestamp";
  const replayWindowSecs =
    options.replayWindowSecs ?? DEFAULT_REPLAY_WINDOW_SECS;

  const pipelineE = (request: ServeRequest): Effect.Effect<ServeResponse> =>
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: webhook handler validates HMAC, reads metadata headers, routes to a job, and executes sequentially by design
    Effect.gen(function* () {
      if (request.method.toUpperCase() !== "POST") {
        return jsonResponse(405, { error: "Method not allowed" });
      }

      if (options.signingSecret !== false) {
        const check = verifySignedRequest(request, {
          signatureHeader,
          timestampHeader,
          signingSecret: options.signingSecret,
          replayWindowSecs,
        });
        if (!check.ok) {
          return check.response;
        }
      }

      const runId = request.headers["x-run-id"];
      if (!runId) {
        return jsonResponse(400, {
          error: "Missing required header: X-Run-ID",
        });
      }

      const attemptHeader = request.headers["x-attempt"];
      const parsedAttempt = attemptHeader
        ? Number.parseInt(attemptHeader, 10)
        : 1;
      const attempt =
        Number.isFinite(parsedAttempt) &&
        parsedAttempt >= 1 &&
        parsedAttempt <= MAX_ATTEMPT
          ? parsedAttempt
          : 1;

      const runTokenJwt = request.headers["x-run-token"];
      if (runTokenJwt !== undefined && !RUN_TOKEN_PATTERN.test(runTokenJwt)) {
        return jsonResponse(400, {
          error: "Malformed X-Run-Token header",
        });
      }

      const meta: RunMetadata = {
        runId,
        jobId: request.headers[HEADERS.jobId],
        jobSlug: request.headers[HEADERS.jobSlug],
        attempt,
        runTokenJwt,
        secrets: extractSecrets(request.headers),
        previousError: request.headers[HEADERS.previousError],
        lastCheckpoint: parseLastCheckpoint(
          request.headers[HEADERS.lastCheckpoint]
        ),
        lastCheckpointAt: request.headers[HEADERS.checkpointAt],
        trace: extractTrace(request.headers),
      };

      const parsedBody = yield* Effect.try({
        try: () => {
          const raw =
            typeof request.body === "string"
              ? request.body
              : request.body.toString("utf-8");
          return raw.length > 0 ? JSON.parse(raw) : undefined;
        },
        catch: () => "invalid",
      }).pipe(Effect.result);
      if (Result.isFailure(parsedBody)) {
        return jsonResponse(400, { error: "Invalid JSON body" });
      }
      let payload: unknown = parsedBody.success;

      const lookup = lookupJob(
        options.jobs,
        jobsBySlug,
        meta.jobSlug,
        meta.jobId,
        options.jobIds
      );
      if (!lookup.ok) {
        if (lookup.status === 404 && meta.jobSlug !== undefined) {
          options.onError?.(
            new Error(`Unknown job slug received: ${meta.jobSlug}`),
            {
              source: "serve",
              phase: "preflight",
              runId: meta.runId,
              jobSlug: meta.jobSlug,
              attempt: meta.attempt,
            }
          );
        }
        return jsonResponse(lookup.status, { error: lookup.error });
      }
      const { job } = lookup;

      if (!job.run) {
        return jsonResponse(404, {
          error: `Job "${job.slug}" has no run handler`,
        });
      }

      if (job.schema) {
        const validated = yield* Effect.tryPromise({
          try: () =>
            Promise.resolve(
              (job.schema as SchemaAdapter<unknown>).parse(payload)
            ),
          catch: (cause) => new UserCodeFailure({ cause }),
        }).pipe(Effect.result);
        if (Result.isFailure(validated)) {
          options.onError?.(validated.failure.cause, {
            source: "serve",
            phase: "validation",
            runId: meta.runId,
            jobSlug: job.slug,
            attempt: meta.attempt,
          });
          return jsonResponse(400, {
            error: "Payload validation failed",
            details: summarizeValidationError(validated.failure.cause),
          });
        }
        payload = validated.success;
      }

      const ctx = buildRunContext(options, meta);
      const runFn = job.run;

      // `Effect.tryPromise` wraps the user-supplied handler trio. When
      // `executionTimeoutMs` is set, `Effect.timeoutOrElse` enforces it and
      // converts the late completion into a synthetic 504. Result way, the
      // wire body is sanitized — the raw cause is routed to `onError`.

      const runE = Effect.tryPromise({
        try: () =>
          runWithExtractedContext(meta.trace, async () => {
            await job.onStart?.({ payload, ctx });
            const output = await runFn(payload, ctx);
            await job.onSuccess?.({ payload, output, ctx });
            return output;
          }),
        catch: (cause) => new UserCodeFailure({ cause }),
      });

      const runWithTimeout =
        options.executionTimeoutMs !== undefined &&
        options.executionTimeoutMs > 0
          ? runE.pipe(
              Effect.timeoutOrElse({
                duration: Duration.millis(options.executionTimeoutMs),
                orElse: () => Effect.fail(new ExecutionTimeout()),
              })
            )
          : runE;

      const outcome = yield* runWithTimeout.pipe(Effect.result);

      if (Result.isFailure(outcome)) {
        const error = outcome.failure;
        const isTimeout = error._tag === "ExecutionTimeout";
        const raw = isTimeout
          ? new Error(
              `job "${job.slug}" exceeded executionTimeoutMs of ${options.executionTimeoutMs}ms`
            )
          : error.cause;
        yield* Effect.tryPromise({
          try: () =>
            Promise.resolve(job.onFailure?.({ payload, error: raw, ctx })),
          catch: () => undefined,
        }).pipe(Effect.ignore);
        options.onError?.(raw, {
          source: "serve",
          phase: "execution",
          runId: meta.runId,
          jobSlug: job.slug,
          attempt: meta.attempt,
        });
        return isTimeout
          ? jsonResponse(504, { error: "Job execution timed out" })
          : jsonResponse(500, { error: "Internal job execution error" });
      }

      return jsonResponse(200, { success: true, output: outcome.success });
    });

  return (request: ServeRequest): Promise<ServeResponse> =>
    Effect.runPromise(pipelineE(request));
};
