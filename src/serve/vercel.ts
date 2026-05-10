import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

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
