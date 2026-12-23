import type { ServeOptions } from "../../src/serve";
import { toCloudflareHandler } from "../../src/serve/cloudflare";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

type Env = { readonly STRAIT_SIGNING_SECRET: string };

// Cloudflare Workers: `export default toCloudflareHandler((env) => ({ jobs, signingSecret: env.STRAIT_SIGNING_SECRET }))`;
// the runtime calls fetch(request, env, ctx). PR 5 runs this suite inside workerd.
const mount = ({ signingSecret, ...options }: ServeOptions): HostSend => {
  const worker = toCloudflareHandler((bindings: Env) => ({
    ...options,
    signingSecret: bindings.STRAIT_SIGNING_SECRET,
  }));
  const env: Env = { STRAIT_SIGNING_SECRET: String(signingSecret) };
  return async (request) => answerOf(await worker.fetch(request, env));
};

hostSuite(
  "Cloudflare Workers",
  { call: "SDK-003", refused: "SDK-021" },
  (jobs, secret) => mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Cloudflare Workers", "SDK-012", mount);
