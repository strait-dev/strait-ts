import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

/**
 * Bun.serve adapter for {@link createServeHandler}.
 *
 * Returns a `fetch` handler suitable for `Bun.serve({ fetch })`.
 *
 * @example
 * ```ts
 * import { toBunHandler } from "@strait/ts/serve/bun";
 *
 * const handler = toBunHandler({
 *   jobs: [syncJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * });
 *
 * Bun.serve({ port: 3000, fetch: handler });
 * ```
 */
export const toBunHandler = (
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
