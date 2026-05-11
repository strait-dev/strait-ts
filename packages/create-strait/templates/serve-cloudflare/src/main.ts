import { defineJob, zodSchema } from "@strait/ts";
import { createServeHandler } from "@strait/ts/serve";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

type Env = {
  STRAIT_SIGNING_SECRET: string;
  STRAIT_PROJECT_ID?: string;
};

const buildHandler = (env: Env) => {
  const summarizeJob = defineJob({
    name: "Summarize",
    slug: "summarize",
    projectId: env.STRAIT_PROJECT_ID ?? "proj_default",
    executionMode: "http",
    schema: zodSchema({
      parse: (input: unknown) => input as { text: string },
      toJSON: () => ({ type: "object" }),
    }),
    run: (payload) => ({ summary: payload.text.slice(0, 80) }),
  });

  return toCloudflareHandler({
    handler: createServeHandler({
      signingSecret: env.STRAIT_SIGNING_SECRET,
      jobs: [summarizeJob],
    }),
  });
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    return buildHandler(env)(req);
  },
};
