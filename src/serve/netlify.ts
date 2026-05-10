import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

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
