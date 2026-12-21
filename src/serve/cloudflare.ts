/**
 * Cloudflare Workers host adapter for {@link serve}. A Worker's secrets live in `env`, which the Worker
 * only gets with a request, so the options are a function of `env`; the handler is built once per `env`.
 * When the secret comes from `import { env } from "cloudflare:workers"`, `{ fetch: serve(options) }` works
 * too.
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";

/**
 * Wraps {@link serve} as the default export of a Worker.
 *
 * @example
 * ```ts
 * import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
 * import { sendEmail } from "./jobs";
 *
 * type Env = { readonly STRAIT_SIGNING_SECRET: string };
 *
 * export default toCloudflareHandler((env: Env) => ({ jobs: [sendEmail], secret: env.STRAIT_SIGNING_SECRET }));
 * ```
 */
export const toCloudflareHandler = <Env>(
  options: (env: Env) => ServeOptions
): { readonly fetch: (request: Request, env: Env) => Promise<Response> } => {
  let built:
    | {
        readonly env: Env;
        readonly handler: (request: Request) => Promise<Response>;
      }
    | undefined;
  return {
    fetch: (request, env) => {
      if (built === undefined || built.env !== env) {
        built = { env, handler: serve(options(env)) };
      }
      return built.handler(request);
    },
  };
};
