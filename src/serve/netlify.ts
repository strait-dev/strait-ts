import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  readRequestBodyWithLimit,
} from "./internal/read-body";

/**
 * Netlify Functions (Web Fetch API) adapter for
 * {@link createServeHandler}.
 *
 * @example
 * ```ts
 * // netlify/functions/strait.ts
 * import { toNetlifyHandler } from "@strait/ts/serve/netlify";
 *
 * export default toNetlifyHandler({
 *   jobs: [syncJob],
 *   signingSecret: Netlify.env.get("STRAIT_SIGNING_SECRET"),
 * });
 * ```
 */
export const toNetlifyHandler = (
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
