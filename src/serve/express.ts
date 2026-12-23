/**
 * Express host adapter for {@link serve}. Mount it before any JSON body parser, or behind
 * `express.raw({ type: "*\/*" })`: the signature covers the exact bytes Strait sent. When a JSON parser
 * ran first, the adapter does not serialize the parsed body again; it answers 500 with the fix and logs it.
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";
import type { NodeRequest, NodeResponse } from "./node-http";
import { nodeRequest, rawBodyGone, writeNodeResponse } from "./node-http";

/**
 * The part of Express's `next` the adapter calls on an unexpected error.
 *
 * @example
 * ```ts
 * import type { ExpressNext } from "@strait/ts/serve/express";
 *
 * const skip = (_request: unknown, _response: unknown, next: ExpressNext) => next();
 * ```
 */
export type ExpressNext = (error?: unknown) => void;

/**
 * Wraps {@link serve} as an Express route handler.
 *
 * @example
 * ```ts
 * import express from "express";
 * import { toExpressHandler } from "@strait/ts/serve/express";
 * import { sendEmail } from "./jobs";
 *
 * const app = express();
 * // Before app.use(express.json()), so the body reaches Strait's check as raw bytes.
 * app.post("/api/strait", toExpressHandler({ jobs: [sendEmail] }));
 * app.use(express.json());
 * ```
 */
export const toExpressHandler = (
  options: ServeOptions
): ((
  req: NodeRequest,
  res: NodeResponse,
  next: ExpressNext
) => Promise<void>) => {
  const handler = serve(options);
  return async (req, res, next) => {
    try {
      const request = await nodeRequest(req);
      const response =
        request === undefined
          ? rawBodyGone(
              "Express",
              'Mount the Strait route before express.json(), or give it express.raw({ type: "*/*" }).',
              options.logger
            )
          : await handler(request);
      await writeNodeResponse(response, res);
    } catch (error) {
      next(error);
    }
  };
};
