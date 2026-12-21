import { serve } from "@strait/ts/serve";

import { syncInventory } from "../_shared/sync-inventory";

// serve() reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
const strait = serve({ jobs: [syncInventory] });

Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  routes: { "/api/strait": { POST: strait } },
  fetch: () => new Response("Not Found", { status: 404 }),
});
