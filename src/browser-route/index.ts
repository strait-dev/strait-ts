/**
 * `createBrowserRoute()`: the route of your server that the hooks of `@strait/react` call. It keeps the API key on the
 * server, and lets a browser trigger and read only what a list and a function of yours allow. It is one Web
 * `(Request) => Promise<Response>`, as `serve()` is.
 *
 * @module
 */
import { ConfigProvider, Effect } from "effect";
import { callerOf } from "../client/caller";
import { services } from "../client/promise";
import { runSync } from "../client/run-promise";
import { configOf } from "./config";
import { handle } from "./handle";
import type { Allowed, BrowserRouteOptions } from "./types";

export type { LogEntry, LoggerOption } from "../log/logger";
export type { BrowserCall, BrowserRouteOptions } from "./types";

/**
 * Makes the route that browsers call through `createHooks` of `@strait/react`. Mount it for `GET` and `POST` on one
 * path: the hooks call `/api/strait/browser` by default.
 *
 * - Only the jobs and workflows of `allow` exist for it. A run of another one is answered as a run that does not exist.
 * - `authorize` decides on every trigger and every read, with the request, the slug, the checked input and the run id.
 *   It must return `true`.
 * - A page of another site cannot use the cookies of your users: a request must come from the origin of the route, or
 *   from one of `origins`.
 * - The browser gets no text of an internal error, only the declared errors of the definition. The rest is logged.
 *
 * It throws a `StraitError` with code `strait.invalid_config` when an option is wrong or there is no API key.
 *
 * @example
 * ```ts
 * // app/api/strait/browser/route.ts (Next.js App Router)
 * import { createBrowserRoute } from "@strait/ts/browser-route";
 * import { sendWelcomeEmail } from "./jobs";
 *
 * declare const userOf: (request: Request) => Promise<{ readonly id: string } | null>;
 *
 * const route = createBrowserRoute({
 *   allow: [sendWelcomeEmail],
 *   authorize: async ({ request, input }) => {
 *     const user = await userOf(request);
 *     return user !== null && input.userId === user.id;
 *   },
 * });
 *
 * export { route as GET, route as POST };
 * ```
 */
export const createBrowserRoute = <
  const Definitions extends readonly Allowed[],
>(
  options: BrowserRouteOptions<Definitions>
): ((request: Request) => Promise<Response>) => {
  const [http, random] = services(options?.fetch);
  const config = runSync(
    configOf(options, http, random).pipe(
      // The environment as it is now, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
      )
    ),
    callerOf(createBrowserRoute)
  );
  return (request) => Effect.runPromise(handle(config, request));
};
