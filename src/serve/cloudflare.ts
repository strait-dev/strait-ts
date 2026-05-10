import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

/**
 * Cloudflare Workers adapter for {@link createServeHandler}.
 *
 * Returns a handler suitable for `fetch(request, env, ctx)`.
 *
 * @example
 * ```ts
 * import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
 *
 * const handler = toCloudflareHandler({
 *   jobs: [syncJob],
 *   signingSecret: env.STRAIT_SIGNING_SECRET,
 * });
 *
 * export default {
 *   fetch: handler,
 * };
 * ```
 */
export const toCloudflareHandler = (
  options: ServeHandlerOptions
): ((request: Request) => Promise<Response>) => {
  const handler = createServeHandler(options);

  return async (request: Request): Promise<Response> => {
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
