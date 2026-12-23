import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

// Next.js App Router on Vercel (Node): app/api/strait/route.ts does `export const POST = serve({ jobs })`,
// and Next calls POST with the Web Request.
const mount = (options: ServeOptions): HostSend => {
  const POST = serve(options);
  return async (request) => answerOf(await POST(request));
};

hostSuite(
  "Next.js on Vercel (Node)",
  { call: "SDK-001", refused: "SDK-019" },
  (jobs, secret) => mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Next.js on Vercel (Node)", "SDK-010", mount);
