import { defineJob, zodSchema } from "@strait/ts";
import { createServeHandler } from "@strait/ts/serve";
import { toVercelHandler } from "@strait/ts/serve/vercel";

const signingSecret = process.env.STRAIT_SIGNING_SECRET;
if (!signingSecret) {
  throw new Error("STRAIT_SIGNING_SECRET is required");
}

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

const handler = createServeHandler({
  signingSecret,
  jobs: [summarizeJob],
});

export const POST = toVercelHandler({ handler });
