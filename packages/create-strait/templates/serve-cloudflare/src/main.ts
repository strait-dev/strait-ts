import { defineJob, zodSchema } from "@strait/ts";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

type Env = {
  readonly STRAIT_SIGNING_SECRET: string;
  readonly STRAIT_PROJECT_ID?: string;
};

// Workers get their secrets as bindings, so toCloudflareHandler builds serve() from env.
export default toCloudflareHandler((env: Env) => {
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

  return { jobs: [summarizeJob], secret: env.STRAIT_SIGNING_SECRET };
});
