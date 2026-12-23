import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

// Vercel Edge: the route exports `runtime = "edge"` and the same `POST = serve({ jobs })`. The handler uses
// only Web APIs (SDK-031 checks the bundle); PR 5 runs this suite inside edge-runtime.
const mount = (options: ServeOptions): HostSend => {
  const POST = serve(options);
  return async (request) => answerOf(await POST(request));
};

hostSuite(
  "Vercel Edge",
  { call: "SDK-002", refused: "SDK-020" },
  (jobs, secret) => mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Vercel Edge", "SDK-011", mount);
