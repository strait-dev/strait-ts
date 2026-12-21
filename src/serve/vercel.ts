import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  readRequestBodyWithLimit,
} from "./internal/read-body";

/**
 * Vercel / Next.js app-router adapter for {@link createServeHandler}.
 *
 * Use the returned `POST` export inside `app/api/strait/route.ts`:
 *
 * @example
 * ```ts
 * // app/api/strait/route.ts
 * import { toVercelHandler } from "@strait/ts/serve/vercel";
 *
 * export const POST = toVercelHandler({
 *   jobs: [syncJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * });
 * ```
 */
export const toVercelHandler = (
  options: ServeHandlerOptions
): ((request: Request) => Promise<Response>) => {
  const handler = createServeHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return async (request: Request): Promise<Response> => {
    let body: string;
    try {
      body = await readRequestBodyWithLimit(request, maxBodyBytes);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        const res = bodyTooLargeResponse(err);
        return new Response(res.body, {
          status: res.status,
          headers: res.headers,
        });
      }
      throw err;
    }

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
