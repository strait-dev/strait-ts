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

// serve() reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
const strait = serve({ jobs: [summarizeJob] });

const port = Number(process.env.PORT ?? 3000);

Bun.serve({
  port,
  routes: { "/api/strait": { POST: strait } },
  fetch: () => new Response("Not Found", { status: 404 }),
});

console.log(`Strait serve listening on http://localhost:${port}/api/strait`);
