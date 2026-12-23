import { serve } from "@strait/ts/serve";

import { app } from "./app.ts";

// In production serve() needs STRAIT_SIGNING_SECRET and does not start without it. `npm run dev` runs without one.
const strait = serve({ jobs: app.jobs, workflows: app.workflows });

const port = Number(process.env.PORT ?? 3000);
// In development nothing is signed, so only this machine may call it.
const hostname =
  process.env.NODE_ENV === "development" ? "127.0.0.1" : "0.0.0.0";
Bun.serve({
  hostname,
  port,
  routes: { "/api/strait": { POST: strait } },
  fetch: () => new Response("Not Found", { status: 404 }),
});
console.log(`Listening on http://localhost:${port}/api/strait`);
