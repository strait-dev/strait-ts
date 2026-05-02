import type { StraitClientLike } from "./authoring/create-run-context-from-client";
import { createRunContextFromClient } from "./authoring/create-run-context-from-client";
import type { RunContext } from "./authoring/job";
import type { SchemaAdapter } from "./authoring/types";
import { verifyWebhookSignature } from "./node/webhooks";

/**
 * A job definition compatible with the serve handler.
 *
 * Any object returned by `defineJob()` satisfies this interface, so you
 * can pass job definitions directly to `createServeHandler`.
 */
export type ServeJob = {
  readonly slug: string;
  readonly run?: (
    payload: unknown,
    ctx: RunContext
  ) => Promise<unknown> | unknown;
  readonly schema?: SchemaAdapter<unknown>;
  readonly onSuccess?: (context: {
    readonly payload: unknown;
    readonly output: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onFailure?: (context: {
    readonly payload: unknown;
    readonly error: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onStart?: (context: {
    readonly payload: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
};

/**
 * Configuration for {@link createServeHandler}.
 */
export type ServeHandlerOptions = {
  /** Job definitions the handler can execute. */
  readonly jobs: readonly ServeJob[];
  /**
   * HMAC signing secret for webhook verification.
   * When provided, all requests must include a valid signature.
   */
  readonly signingSecret?: string;
  /**
   * Name of the HTTP header carrying the HMAC signature.
   *
   * @default "x-strait-signature"
   */
  readonly signatureHeader?: string;
  /** Called when an unhandled error occurs during job execution. */
  readonly onError?: (error: unknown) => void;
  /**
   * A Strait SDK client used to build a fully-wired {@link RunContext} for
   * each invocation. When provided, jobs can call `ctx.logger.*`,
   * `ctx.checkpoint`, `ctx.reportProgress`, `ctx.heartbeat`, and the optional
   * lifecycle methods (`saveOutput`, `state`, `memory`, `spawn`, etc.) and
   * those calls reach the API. When omitted, the handler falls back to a
   * minimal stub where logger/checkpoint/progress/heartbeat are silently
   * dropped — useful for tiny deployments that just want to receive payloads.
   *
   * @example
   * ```ts
   * import { createClientFromEnv, createServeHandler } from "@strait/ts";
   *
   * const handler = createServeHandler({
   *   jobs: [syncJob],
   *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
   *   client: createClientFromEnv(),
   * });
   * ```
   */
  readonly client?: StraitClientLike;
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
};

const jsonResponse = (
  status: number,
  body: Record<string, unknown>
): ServeResponse => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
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

/**
 * Creates a framework-agnostic HTTP handler that receives webhooks from
 * the Strait API, verifies HMAC signatures, matches job slugs to
 * registered definitions, and executes them.
 *
 * This is the core primitive that all framework adapters (Hono, Express,
 * Next.js, etc.) wrap. Each adapter converts its native request/response
 * to the {@link ServeRequest}/{@link ServeResponse} types.
 *
 * Pass `client` to wire jobs to a fully-functional {@link RunContext} so
 * `ctx.logger.*`, `ctx.checkpoint`, `ctx.reportProgress`, `ctx.heartbeat`,
 * and the optional lifecycle methods reach the API. Without a client, those
 * calls are silently dropped.
 *
 * @param options - Handler configuration with jobs, optional signing secret, and optional SDK client.
 * @returns An async function that processes a {@link ServeRequest} and returns a {@link ServeResponse}.
 *
 * @example
 * ```ts
 * import { createClientFromEnv, createServeHandler, defineJob } from "@strait/ts";
 *
 * const handler = createServeHandler({
 *   jobs: [syncJob, processJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 *   client: createClientFromEnv(),
 * });
 *
 * // In your framework adapter:
 * const response = await handler({
 *   method: "POST",
 *   url: "/api/strait",
 *   headers: req.headers,
 *   body: rawBody,
 * });
 * ```
 */
export const createServeHandler = (
  options: ServeHandlerOptions
): ((request: ServeRequest) => Promise<ServeResponse>) => {
  const jobsBySlug = new Map(options.jobs.map((j) => [j.slug, j]));
  const signatureHeader = options.signatureHeader ?? "x-strait-signature";

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: webhook handler validates HMAC, parses body, matches jobs, and executes sequentially by design
  return async (request: ServeRequest): Promise<ServeResponse> => {
    // Only accept POST
    if (request.method.toUpperCase() !== "POST") {
      return jsonResponse(405, { error: "Method not allowed" });
    }

    // Verify HMAC signature
    if (options.signingSecret) {
      const signature = request.headers[signatureHeader];
      if (!signature) {
        return jsonResponse(401, { error: "Missing signature" });
      }

      const isValid = verifyWebhookSignature(
        request.body,
        signature,
        options.signingSecret
      );

      if (!isValid) {
        return jsonResponse(401, { error: "Invalid signature" });
      }
    }

    // Parse body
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

    const { job_slug, run_id, payload, attempt } = webhookBody;

    if (job_slug === undefined || run_id === undefined) {
      return jsonResponse(400, {
        error: "Missing required fields: job_slug, run_id",
      });
    }

    // Match job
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

    // Validate payload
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

    // Execute job
    const ctx = options.client
      ? createRunContextFromClient(options.client, run_id, {
          attempt: attempt ?? 1,
        })
      : createMinimalRunContext(run_id, attempt ?? 1);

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
