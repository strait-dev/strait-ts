import { defineJob, zodSchema } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import { Hono } from "hono";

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

const app = new Hono();

app.get("/", (c) => c.text("Strait serve handler: POST /api/strait"));
app.post("/api/strait", (c) => strait(c.req.raw));

export default app;
