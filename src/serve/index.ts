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
 * Shape of the webhook body sent by the Strait API when triggering a job.
 */
type WebhookBody = {
  readonly job_slug: string;
  readonly run_id: string;
  readonly payload: unknown;
  readonly attempt?: number;
  readonly run_token_jwt?: string;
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
  webhookBody: WebhookBody
): RunContext => {
  const { run_id, run_token_jwt, attempt } = webhookBody;
  const attemptNumber = attempt ?? 1;

  if (run_token_jwt && options.clientFactory) {
    const scoped = options.clientFactory(run_token_jwt);
    return createRunContextFromClient(scoped, run_id, {
      attempt: attemptNumber,
    });
  }

  if (options.client) {
    return createRunContextFromClient(options.client, run_id, {
      attempt: attemptNumber,
    });
  }

  return createMinimalRunContext(run_id, attemptNumber);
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

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: webhook handler validates HMAC, parses body, matches jobs, and executes sequentially by design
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

    let webhookBody: WebhookBody;
    try {
      const raw =
        typeof request.body === "string"
          ? request.body
          : request.body.toString("utf-8");
      webhookBody = JSON.parse(raw) as WebhookBody;
    } catch {
      return jsonResponse(400, { error: "Invalid JSON body" });
    }

    const { job_slug, run_id, payload } = webhookBody;

    if (job_slug === undefined || run_id === undefined) {
      return jsonResponse(400, {
        error: "Missing required fields: job_slug, run_id",
      });
    }

    const job = jobsBySlug.get(job_slug);
    if (!job) {
      return jsonResponse(404, {
        error: `No job registered for slug: ${job_slug}`,
      });
    }

    if (!job.run) {
      return jsonResponse(404, {
        error: `Job "${job_slug}" has no run handler`,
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

    const ctx = buildRunContext(options, webhookBody);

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
