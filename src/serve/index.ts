import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext } from "../authoring/job";
import type { SchemaAdapter } from "../authoring/types";
import { ReplayWindowError, SignatureError } from "../errors";
import { verifyWebhookSignatureWithTimestamp } from "../node/webhooks";

/** Default 5-minute replay window per the orchestration-only spec. */
const DEFAULT_REPLAY_WINDOW_SECS = 5 * 60;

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
  readonly run?: (
    payload: TPayload,
    ctx: RunContext
  ) => Promise<TOutput> | TOutput;
  readonly schema?: SchemaAdapter<TPayload>;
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
   * HMAC signing secret for webhook verification. When provided, all
   * requests must carry both a valid signature header and a recent
   * timestamp header (default `X-Strait-Timestamp`).
   */
  readonly signingSecret?: string;
  /**
   * Name of the HTTP header carrying the HMAC signature.
   *
   * @default "x-strait-signature"
   */
  readonly signatureHeader?: string;
  /**
   * Name of the HTTP header carrying the unix-seconds timestamp used in
   * `${timestamp}.${body}` HMAC signing.
   *
   * @default "x-strait-timestamp"
   */
  readonly timestampHeader?: string;
  /**
   * Maximum allowed clock skew (in seconds) between the producer's
   * timestamp and the handler's local clock. Requests outside the window
   * are rejected with {@link ReplayWindowError}.
   *
   * @default 300 (5 minutes)
   */
  readonly replayWindowSecs?: number;
  /** Called when an unhandled error occurs during job execution. */
  readonly onError?: (error: unknown) => void;
  /**
   * Optional Strait SDK client used to build a fully-wired
   * {@link RunContext} for each invocation. Pass this when the same client
   * (with org-level credentials) should service every run.
   */
  readonly client?: StraitClientLike;
  /**
   * Optional factory invoked when the inbound webhook body carries
   * `run_token_jwt`. Lets the handler build a per-run, JWT-scoped client
   * so `ctx.checkpoint`/`ctx.heartbeat`/etc. authorise as the run.
   *
   * Takes precedence over {@link client} when both are configured and the
   * webhook body contains a token. Falls back to {@link client} when no
   * token is present.
   */
  readonly clientFactory?: (runTokenJwt: string) => StraitClientLike;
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
        skewSeconds: err.skewSeconds,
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
const createMinimalRunContext = (
  runId: string,
  attempt: number
): RunContext => ({
  runId,
  attempt,
  signal: new AbortController().signal,
  logger: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  },
  checkpoint: () => Promise.resolve(),
  reportProgress: () => Promise.resolve(),
  heartbeat: () => Promise.resolve(),
});

type SignatureCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly response: ServeResponse };

/**
 * Extracts the raw HMAC hex from a Strait signature header.
 *
 * Strait ships the header as `v1=<hex>` for orchestration webhooks and as
 * `t=<ts>,d=<delivery>,v1=<hex>` for notification webhooks. Older versions
 * may ship the bare hex. This helper accepts all three shapes.
 */
const parseSignatureHeader = (header: string): string => {
  if (!header.includes("=")) {
    return header.trim();
  }
  for (const part of header.split(",")) {
    const [key, ...rest] = part.split("=");
    if (key?.trim() === "v1" && rest.length > 0) {
      return rest.join("=").trim();
    }
  }
  return header.trim();
};

const verifySignedRequest = (
  request: ServeRequest,
  options: Required<
    Pick<ServeHandlerOptions, "signatureHeader" | "timestampHeader">
  > & {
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

  const timestamp = request.headers[options.timestampHeader];
  if (!timestamp) {
    const err = new SignatureError({
      message: `missing ${options.timestampHeader} header`,
      reason: "missing",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const tsSeconds = Number(timestamp);
  if (!Number.isFinite(tsSeconds)) {
    const err = new SignatureError({
      message: `malformed ${options.timestampHeader} header`,
      reason: "malformed",
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const skewSeconds = Math.abs(Date.now() / 1000 - tsSeconds);
  if (skewSeconds > options.replayWindowSecs) {
    const err = new ReplayWindowError({
      message: `timestamp skew ${skewSeconds.toFixed(0)}s exceeds window ${options.replayWindowSecs}s`,
      skewSeconds,
      maxSkewSeconds: options.replayWindowSecs,
    });
    return { ok: false, response: jsonResponse(401, errorToJson(err)) };
  }

  const isValid = verifyWebhookSignatureWithTimestamp(
    timestamp,
    request.body,
    parseSignatureHeader(signature),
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

  if (runTokenJwt && options.clientFactory) {
    const scoped = options.clientFactory(runTokenJwt);
    return createRunContextFromClient(scoped, runId, { attempt });
  }

  if (options.client) {
    return createRunContextFromClient(options.client, runId, { attempt });
  }

  return createMinimalRunContext(runId, attempt);
};

type JobLookupResult =
  | { readonly ok: true; readonly job: AnyServeJob }
  | { readonly ok: false; readonly status: number; readonly error: string };

/**
 * Selects which {@link AnyServeJob} should handle a request.
 *
 * Routing precedence:
 *   1. If the server supplies `X-Job-Slug`, look up by slug.
 *   2. Otherwise, fall back to the single-job-per-endpoint convention:
 *      if exactly one job is registered, dispatch to it.
 *   3. If neither matches, refuse with 400/404.
 *
 * The slug header is the long-term contract; the fallback covers today's
 * server which only ships `X-Job-ID`. Tracked server-side as a separate
 * issue.
 */
const lookupJob = (
  jobs: readonly AnyServeJob[],
  jobsBySlug: ReadonlyMap<string, AnyServeJob>,
  slugHeader: string | undefined
): JobLookupResult => {
  if (slugHeader !== undefined) {
    const job = jobsBySlug.get(slugHeader);
    if (!job) {
      return {
        ok: false,
        status: 404,
        error: `No job registered for slug: ${slugHeader}`,
      };
    }
    return { ok: true, job };
  }

  if (jobs.length === 1) {
    return { ok: true, job: jobs[0] as AnyServeJob };
  }

  return {
    ok: false,
    status: 400,
    error:
      "Cannot route request: server did not send X-Job-Slug header and multiple jobs are registered on this handler",
  };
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
 * @param options - Handler configuration.
 * @returns An async function that processes a {@link ServeRequest} and
 *   returns a {@link ServeResponse}.
 */
export const createServeHandler = (
  options: ServeHandlerOptions
): ((request: ServeRequest) => Promise<ServeResponse>) => {
  const jobsBySlug = new Map(options.jobs.map((j) => [j.slug, j]));
  const signatureHeader = options.signatureHeader ?? "x-strait-signature";
  const timestampHeader = options.timestampHeader ?? "x-strait-timestamp";
  const replayWindowSecs =
    options.replayWindowSecs ?? DEFAULT_REPLAY_WINDOW_SECS;

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: webhook handler validates HMAC, reads metadata headers, routes to a job, and executes sequentially by design
  return async (request: ServeRequest): Promise<ServeResponse> => {
    if (request.method.toUpperCase() !== "POST") {
      return jsonResponse(405, { error: "Method not allowed" });
    }

    if (options.signingSecret) {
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
    const attempt = Number.isFinite(parsedAttempt) ? parsedAttempt : 1;

    const meta: RunMetadata = {
      runId,
      jobId: request.headers["x-job-id"],
      jobSlug: request.headers["x-job-slug"],
      attempt,
      runTokenJwt: request.headers["x-run-token"],
    };

    let payload: unknown;
    try {
      const raw =
        typeof request.body === "string"
          ? request.body
          : request.body.toString("utf-8");
      payload = raw.length > 0 ? JSON.parse(raw) : undefined;
    } catch {
      return jsonResponse(400, { error: "Invalid JSON body" });
    }

    const lookup = lookupJob(options.jobs, jobsBySlug, meta.jobSlug);
    if (!lookup.ok) {
      return jsonResponse(lookup.status, { error: lookup.error });
    }
    const job = lookup.job;

    if (!job.run) {
      return jsonResponse(404, {
        error: `Job "${job.slug}" has no run handler`,
      });
    }

    if (job.schema) {
      try {
        await job.schema.parse(payload);
      } catch (validationError) {
        return jsonResponse(400, {
          error: "Payload validation failed",
          details: String(validationError),
        });
      }
    }

    const ctx = buildRunContext(options, meta);

    try {
      await job.onStart?.({ payload, ctx });
      const output = await job.run(payload, ctx);
      await job.onSuccess?.({ payload, output, ctx });
      return jsonResponse(200, { success: true, output });
    } catch (error) {
      try {
        await job.onFailure?.({ payload, error, ctx });
      } catch {
        // onFailure itself failed
      }
      options.onError?.(error);
      return jsonResponse(500, {
        error: "Job execution failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
};
