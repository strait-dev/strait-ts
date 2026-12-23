import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

// Netlify Functions (v2): `export default serve({ jobs })`; Netlify calls it with the Request and a context.
const mount = (options: ServeOptions): HostSend => {
  const handler: (
    request: Request,
    context: { readonly site: { readonly id: string } }
  ) => Promise<Response> = serve(options);
  return async (request) =>
    answerOf(await handler(request, { site: { id: "site_1" } }));
};

hostSuite("Netlify", { call: "SDK-004", refused: "SDK-022" }, (jobs, secret) =>
  mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Netlify", "SDK-013", mount);
