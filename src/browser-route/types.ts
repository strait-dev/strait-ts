/**
 * The types of the browser route. Nothing here names an Effect type.
 *
 * @module
 */

import type { RunId } from "../client/ids";
import type { FetchLike } from "../client/promise";
import type { AnyDefinition, InputOf, SlugOf } from "../definition/carried";
import type { LoggerOption } from "../log/logger";

/** A definition of `defineJob` or `defineWorkflow`, as the list of the route reads it. @internal */
export interface Allowed extends AnyDefinition {
  readonly kind: "job" | "workflow";
  readonly slug: string;
}

/**
 * What a browser asks for, as the `authorize` function of the route gets it. Check `slug` first: it says which type
 * `input` has.
 *
 * - `action`: `"trigger"` starts a run; `"read"` follows the status, the output and the text of one.
 * - `slug`: the job or the workflow. It is one of `allow`.
 * - `input`: what the run is started with, or was started with. It fits the input schema, as the caller sent it.
 * - `runId`: the run to read; there is none before a trigger.
 * - `request`: the request of the browser, for its cookies and headers. The route has read its body.
 *
 * @example
 * ```ts
 * import type { BrowserCall } from "@strait/ts/browser-route";
 * import type { sendWelcomeEmail } from "./jobs";
 *
 * const isOwn = (call: BrowserCall<typeof sendWelcomeEmail>, userId: string) => call.input.userId === userId;
 * ```
 */
export type BrowserCall<D extends AnyDefinition> = D extends AnyDefinition
  ? {
      readonly input: InputOf<D>;
      readonly request: Request;
      readonly slug: SlugOf<D>;
    } & (
      | { readonly action: "read"; readonly runId: RunId }
      | { readonly action: "trigger"; readonly runId?: undefined }
    )
  : never;

/**
 * The options of {@link createBrowserRoute}. `allow` and `authorize` are required: nothing is open by default.
 *
 * @example
 * ```ts
 * import { type BrowserRouteOptions, createBrowserRoute } from "@strait/ts/browser-route";
 * import { summarize } from "./jobs";
 *
 * const options: BrowserRouteOptions<readonly [typeof summarize]> = {
 *   allow: [summarize],
 *   authorize: ({ request }) => request.headers.get("authorization") === `Bearer ${process.env.INTERNAL_TOKEN}`,
 * };
 * export const POST = createBrowserRoute(options);
 * ```
 */
export interface BrowserRouteOptions<
  Definitions extends readonly AnyDefinition[],
> {
  /**
   * The jobs and workflows a browser may ask for. Every other one, and each of its runs, is refused as if it did not
   * exist. Two of one slug are refused at start.
   */
  readonly allow: Definitions;
  /**
   * Allows plain `http://` for a host that is not local, such as `http://strait:8080` in a private network. The API key
   * then travels without encryption. Default: `STRAIT_ALLOW_HTTP`, else `false`.
   */
  readonly allowHttp?: boolean | undefined;
  /** The API key. Left out, `STRAIT_API_KEY` is read. It stays on the server. */
  readonly apiKey?: string | undefined;
  /** The Strait API. Left out, `STRAIT_API_URL` is read. Without either, the route does not start. */
  readonly apiUrl?: string | undefined;
  /**
   * Decides on each trigger, and on each read when its stream opens. Only `true` allows. Anything else refuses, and so
   * does an error that is thrown.
   */
  readonly authorize: (
    call: BrowserCall<Definitions[number]>
  ) => boolean | Promise<boolean>;
  /** The `fetch` to call Strait with. Default: the global `fetch`. */
  readonly fetch?: FetchLike | undefined;
  /**
   * Where the route logs why it could not answer, which the browser is not told: a level for the console, a function,
   * or `false`. Default: the console from level `"info"`.
   */
  readonly logger?: LoggerOption | undefined;
  /** The longest body of a trigger, in bytes. Default: 262144 (256 KiB). */
  readonly maxBodyBytes?: number | undefined;
  /**
   * Origins that may call the route beside its own, such as `https://app.example.com`. For pages that send a token in a
   * header. The route sends no CORS headers: those come from your framework.
   */
  readonly origins?: readonly string[] | undefined;
}
