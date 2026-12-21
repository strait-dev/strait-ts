import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

// Next.js App Router on Vercel (Node): app/api/strait/route.ts does `export const POST = serve({ jobs })`,
// and Next calls POST with the Web Request.
hostSuite(
  "Next.js on Vercel (Node)",
  { call: "SDK-001", refused: "SDK-019" },
  (jobs, secret) => {
    const POST = serve({ jobs, secret });
    return async (request) => answerOf(await POST(request));
  }
);
