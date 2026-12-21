import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  enforceBufferedBodyLimit,
} from "./internal/read-body";

/** Minimal Express-style request shape consumed by the adapter. */
export type ExpressRequest = {
  readonly method: string;
  readonly originalUrl?: string | undefined;
  readonly url?: string | undefined;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawBody?: string | Buffer | undefined;
  readonly body?: unknown | undefined;
};

/** Minimal Express-style response shape consumed by the adapter. */
export type ExpressResponse = {
  status: (code: number) => ExpressResponse;
  setHeader: (name: string, value: string) => void;
  send: (body: string) => void;
};

export type ExpressNextFunction = (err?: unknown) => void;

const flattenHeader = (
  value: string | string[] | undefined
): string | undefined => (Array.isArray(value) ? value.join(",") : value);

const resolveBody = (req: ExpressRequest): string | Buffer => {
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
 * Express middleware adapter for {@link createServeHandler}.
 *
 * The adapter reads the raw body from `req.rawBody` when available
 * (recommended — mount `express.raw({ type: "application/json" })` so
 * HMAC verification sees the unmodified bytes); falls back to
 * `req.body` (string, Buffer, or parsed JSON) otherwise.
 *
 * @example
 * ```ts
 * import express from "express";
 * import { toExpressHandler } from "@strait/ts/serve/express";
 *
 * const app = express();
 * app.post(
 *   "/api/strait",
 *   express.raw({ type: "application/json" }),
 *   toExpressHandler({
 *     jobs: [syncJob],
 *     signingSecret: process.env.STRAIT_SIGNING_SECRET,
 *   })
 * );
 * ```
 */
export const toExpressHandler = (
  options: ServeHandlerOptions
): ((
  req: ExpressRequest,
  res: ExpressResponse,
  next: ExpressNextFunction
) => Promise<void>) => {
  const handler = createServeHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return async (
    req: ExpressRequest,
    res: ExpressResponse,
    next: ExpressNextFunction
  ): Promise<void> => {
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
        res.status(out.status);
        for (const [name, value] of Object.entries(out.headers)) {
          res.setHeader(name, value);
        }
        res.send(out.body);
        return;
      }
      next(err);
      return;
    }

    const serveRequest: ServeRequest = {
      method: req.method,
      url: req.originalUrl ?? req.url ?? "",
      headers,
      body,
    };

    try {
      const response = await handler(serveRequest);
      res.status(response.status);
      for (const [name, value] of Object.entries(response.headers)) {
        res.setHeader(name, value);
      }
      res.send(response.body);
    } catch (err) {
      next(err);
    }
  };
};
