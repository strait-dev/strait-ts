/**
 * Next.js Pages Router host adapter for {@link serve}. The API route must turn Next's body parser off
 * (`export const config = { api: { bodyParser: false } }`): the signature covers the exact bytes Strait
 * sent. With the parser on, the adapter answers 500 with the fix and logs it. App Router route handlers
 * need no adapter: `export const POST = serve({ jobs })`.
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";
import type { NodeRequest, NodeResponse } from "./node-http";
import { nodeRequest, rawBodyGone, writeNodeResponse } from "./node-http";

/**
 * Wraps {@link serve} as the default export of a Pages Router API route.
 *
 * @example
 * ```ts
 * // pages/api/strait.ts
 * import { toNextPagesHandler } from "@strait/ts/serve/next-pages";
 * import { sendEmail } from "../../jobs";
 *
 * export const config = { api: { bodyParser: false } };
 * export default toNextPagesHandler({ jobs: [sendEmail] });
 * ```
 */
export const toNextPagesHandler = (
  options: ServeOptions
): ((req: NodeRequest, res: NodeResponse) => Promise<void>) => {
  const handler = serve(options);
  return async (req, res) => {
    const request = await nodeRequest(req);
    const response =
      request === undefined
        ? rawBodyGone(
            "Next.js Pages",
            "Add `export const config = { api: { bodyParser: false } }` to the API route.",
            options.logger
          )
        : await handler(request);
    await writeNodeResponse(response, res);
  };
};
