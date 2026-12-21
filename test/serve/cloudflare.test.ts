import { toCloudflareHandler } from "../../src/serve/cloudflare";
import { answerOf, hostSuite } from "./harness";

type Env = { readonly STRAIT_SIGNING_SECRET: string };

// Cloudflare Workers: `export default toCloudflareHandler((env) => ({ jobs, secret: env.STRAIT_SIGNING_SECRET }))`;
// the runtime calls fetch(request, env, ctx). PR 5 runs this suite inside workerd.
hostSuite(
  "Cloudflare Workers",
  { call: "SDK-003", refused: "SDK-021" },
  (jobs, secret) => {
    const worker = toCloudflareHandler((bindings: Env) => ({
      jobs,
      secret: bindings.STRAIT_SIGNING_SECRET,
    }));
    const env: Env = { STRAIT_SIGNING_SECRET: secret };
    return async (request) => answerOf(await worker.fetch(request, env));
  }
);
