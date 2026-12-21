import { Hono } from "hono";
import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

// Hono: app.post(path, (c) => handler(c.req.raw)), the raw Web Request with its bytes untouched.
hostSuite("Hono", { call: "SDK-006", refused: "SDK-024" }, (jobs, secret) => {
  const handler = serve({ jobs, secret });
  const app = new Hono();
  app.post("/api/strait", (c) => handler(c.req.raw));
  return async (request) => answerOf(await app.fetch(request));
});
