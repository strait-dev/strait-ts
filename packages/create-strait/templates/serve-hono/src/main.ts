import { serve as listen } from "@hono/node-server";
import { serve } from "@strait/ts/serve";
import { Hono } from "hono";

import { app } from "./app.ts";

// In production serve() needs STRAIT_SIGNING_SECRET and does not start without it. `npm run dev` runs without one.
const strait = serve({ jobs: app.jobs, workflows: app.workflows });

const server = new Hono();
server.get("/", (c) => c.text("Strait calls POST /api/strait"));
// The raw request: the signature covers the exact bytes of the body.
server.post("/api/strait", (c) => strait(c.req.raw));

const port = Number(process.env.PORT ?? 3000);
// In development nothing is signed, so only this machine may call it.
const hostname =
  process.env.NODE_ENV === "development" ? "127.0.0.1" : undefined;
listen({ fetch: server.fetch, hostname, port }, () => {
  console.log(`Listening on http://localhost:${port}/api/strait`);
});
