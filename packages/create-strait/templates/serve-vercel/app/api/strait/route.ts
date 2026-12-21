import { defineJob, zodSchema } from "@strait/ts";
import { serve } from "@strait/ts/serve";

const summarizeJob = defineJob({
  name: "Summarize",
  slug: "summarize",
  projectId: process.env.STRAIT_PROJECT_ID ?? "proj_default",
  executionMode: "http",
  schema: zodSchema({
    parse: (input: unknown) => input as { text: string },
    toJSON: () => ({ type: "object" }),
  }),
  run: (payload) => ({ summary: payload.text.slice(0, 80) }),
});

// A route handler takes a Web Request, so serve() is the handler. It reads
// STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
export const POST = serve({ jobs: [summarizeJob] });
