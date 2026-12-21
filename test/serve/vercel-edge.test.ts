import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

// Vercel Edge: the route exports `runtime = "edge"` and the same `POST = serve({ jobs })`. The handler uses
// only Web APIs (SDK-031 checks the bundle); PR 5 runs this suite inside edge-runtime.
hostSuite(
  "Vercel Edge",
  { call: "SDK-002", refused: "SDK-020" },
  (jobs, secret) => {
    const POST = serve({ jobs, secret });
    return async (request) => answerOf(await POST(request));
  }
);
