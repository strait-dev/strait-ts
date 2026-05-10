import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

/**
 * Minimal Hono context shape consumed by the adapter. Mirrors the
 * relevant subset of `hono`'s `Context` so we don't need a hard
 * dependency on `hono` at runtime.
 */
export type HonoLikeContext = {
  readonly req: {
    readonly raw: Request;
  };
};

/**
 * Hono adapter for {@link createServeHandler}.
 *
 * @example
 * ```ts
 * import { Hono } from "hono";
 * import { toHonoHandler } from "@strait/ts/serve/hono";
 *
 * const app = new Hono();
 * app.post("/api/strait", toHonoHandler({
 *   jobs: [syncJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * }));
 *
 * export default app;
 * ```
 */
export const toHonoHandler = (
  options: ServeHandlerOptions
): ((c: HonoLikeContext) => Promise<Response>) => {
  const handler = createServeHandler(options);

  return async (c: HonoLikeContext): Promise<Response> => {
    const request = c.req.raw;
    const body = await request.text();
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const serveRequest: ServeRequest = {
      method: request.method,
      url: request.url,
      headers,
      body,
    };

    const response = await handler(serveRequest);
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  };
};
