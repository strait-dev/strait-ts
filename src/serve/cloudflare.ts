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
 * Wraps {@link serve} as the default export of a Worker. The Worker's `env` is the environment `serve()` reads:
 * `STRAIT_SIGNING_SECRET`, `STRAIT_CODE_VERSION`, `CF_PAGES_COMMIT_SHA` and `CF_PAGES_URL` come from the bindings.
 *
 * @example
 * ```ts
 * import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
 * import { sendEmail } from "./jobs";
 *
 * type Env = { readonly STRAIT_SIGNING_SECRET: string };
 *
 * export default toCloudflareHandler((env: Env) => ({ jobs: [sendEmail], signingSecret: env.STRAIT_SIGNING_SECRET }));
 * ```
 */
export const toCloudflareHandler = <Env>(
  // TypeScript does not look for unknown names in what an arrow function returns, so the old name is refused here.
  options: (env: Env) => ServeOptions & { readonly secret?: never }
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
        // The bindings are the environment of a Worker: serve() reads its variables there.
        const variables =
          typeof env === "object" && env !== null
            ? (env as Readonly<Record<string, unknown>>)
            : undefined;
        built = { env, handler: serve({ env: variables, ...options(env) }) };
      }
      return built.handler(request);
    },
  };
};
