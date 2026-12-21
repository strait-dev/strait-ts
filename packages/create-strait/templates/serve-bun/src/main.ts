import { serve } from "@strait/ts/serve";

import { jobs } from "./jobs";

// serve() reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it outside development.
const strait = serve({ jobs });

const port = Number(process.env.PORT ?? 3000);

Bun.serve({
  port,
  routes: { "/api/strait": { POST: strait } },
  fetch: () => new Response("Not Found", { status: 404 }),
});

console.log(`Strait serve listening on http://localhost:${port}/api/strait`);
