import { Hono } from "hono";
import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

// Hono: app.post(path, (c) => handler(c.req.raw)), the raw Web Request with its bytes untouched.
const mount = (options: ServeOptions): HostSend => {
  const handler = serve(options);
  const app = new Hono();
  app.post("/api/strait", (c) => handler(c.req.raw));
  return async (request) => answerOf(await app.fetch(request));
};

hostSuite("Hono", { call: "SDK-006", refused: "SDK-024" }, (jobs, secret) =>
  mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Hono", "SDK-015", mount);
