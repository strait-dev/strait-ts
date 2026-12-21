/**
 * SvelteKit host adapter for {@link serve}: a `RequestHandler` that passes the event's Web `Request` on.
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";

/**
 * The part of SvelteKit's `RequestEvent` the adapter reads.
 *
 * @example
 * ```ts
 * import { toSvelteKitHandler, type SvelteKitRequestEvent } from "@strait/ts/serve/sveltekit";
 *
 * const handle = toSvelteKitHandler({ jobs: [] });
 * export const POST = (event: SvelteKitRequestEvent) => handle(event);
 * ```
 */
export type SvelteKitRequestEvent = { readonly request: Request };

/**
 * Wraps {@link serve} as a SvelteKit `POST` handler.
 *
 * @example
 * ```ts
 * // src/routes/api/strait/+server.ts
 * import { toSvelteKitHandler } from "@strait/ts/serve/sveltekit";
 * import { sendEmail } from "$lib/jobs";
 *
 * export const POST = toSvelteKitHandler({ jobs: [sendEmail] });
 * ```
 */
export const toSvelteKitHandler = (
  options: ServeOptions
): ((event: SvelteKitRequestEvent) => Promise<Response>) => {
  const handler = serve(options);
  return (event) => handler(event.request);
};
