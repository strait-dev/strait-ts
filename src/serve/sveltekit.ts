import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  readRequestBodyWithLimit,
} from "./internal/read-body";

/**
 * Minimal SvelteKit `RequestEvent` shape consumed by the adapter.
 * Matches the subset of `@sveltejs/kit`'s `RequestEvent` we need so we
 * don't take a hard dependency on `@sveltejs/kit`.
 */
export type SvelteKitRequestEvent = {
  readonly request: Request;
};

/**
 * SvelteKit adapter for {@link createServeHandler}. Returns a function
 * compatible with the `+server.ts` `POST` export.
 *
 * @example
 * ```ts
 * // src/routes/api/strait/+server.ts
 * import { toSvelteKitHandler } from "@strait/ts/serve/sveltekit";
 *
 * export const POST = toSvelteKitHandler({
 *   jobs: [syncJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * });
 * ```
 */
export const toSvelteKitHandler = (
  options: ServeHandlerOptions
): ((event: SvelteKitRequestEvent) => Promise<Response>) => {
  const handler = createServeHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return async (event: SvelteKitRequestEvent): Promise<Response> => {
    const { request } = event;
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
