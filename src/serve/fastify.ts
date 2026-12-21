import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  enforceBufferedBodyLimit,
} from "./internal/read-body";

/**
 * Minimal Fastify request shape consumed by the adapter. Matches the
 * subset of `FastifyRequest` we need.
 */
export type FastifyLikeRequest = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body?: unknown | undefined;
  readonly rawBody?: string | Buffer | undefined;
};

/** Minimal Fastify reply shape consumed by the adapter. */
export type FastifyLikeReply = {
  status: (code: number) => FastifyLikeReply;
  header: (name: string, value: string) => FastifyLikeReply;
  send: (body: string) => unknown;
};

const flattenHeader = (
  value: string | string[] | undefined
): string | undefined => (Array.isArray(value) ? value.join(",") : value);

const resolveBody = (req: FastifyLikeRequest): string | Buffer => {
  if (req.rawBody !== undefined) {
    return req.rawBody;
  }
  if (typeof req.body === "string") {
    return req.body;
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (req.body !== undefined) {
    return JSON.stringify(req.body);
  }
  return "";
};

/**
 * Fastify route handler for {@link createServeHandler}.
 *
 * Mount the returned function as a `POST` handler. For the HMAC check
 * to pass, register `fastify-raw-body` (or use `addContentTypeParser`
 * to keep the raw body) so the adapter sees the unmodified bytes.
 *
 * @example
 * ```ts
 * import Fastify from "fastify";
 * import rawBody from "fastify-raw-body";
 * import { toFastifyHandler } from "@strait/ts/serve/fastify";
 *
 * const app = Fastify();
 * await app.register(rawBody, { global: false, runFirst: true });
 *
 * app.post(
 *   "/api/strait",
 *   { config: { rawBody: true } },
 *   toFastifyHandler({
 *     jobs: [syncJob],
 *     signingSecret: process.env.STRAIT_SIGNING_SECRET,
 *   })
 * );
 * ```
 */
export const toFastifyHandler = (
  options: ServeHandlerOptions
): ((req: FastifyLikeRequest, reply: FastifyLikeReply) => Promise<unknown>) => {
  const handler = createServeHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return async (
    req: FastifyLikeRequest,
    reply: FastifyLikeReply
  ): Promise<unknown> => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const flat = flattenHeader(value);
      if (flat !== undefined) {
        headers[key.toLowerCase()] = flat;
      }
    }

    const body = resolveBody(req);
    try {
      enforceBufferedBodyLimit(body, maxBodyBytes);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        const out = bodyTooLargeResponse(err);
        reply.status(out.status);
        for (const [name, value] of Object.entries(out.headers)) {
          reply.header(name, value);
        }
        return reply.send(out.body);
      }
      throw err;
    }

    const serveRequest: ServeRequest = {
      method: req.method,
      url: req.url,
      headers,
      body,
    };

    const response = await handler(serveRequest);
    reply.status(response.status);
    for (const [name, value] of Object.entries(response.headers)) {
      reply.header(name, value);
    }
    return reply.send(response.body);
  };
};
