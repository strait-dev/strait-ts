import { Hono } from "hono";
import { serve } from "@strait/ts/serve";

import { syncInventory } from "../_shared/sync-inventory";

// serve() reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
const strait = serve({ jobs: [syncInventory] });

const app = new Hono();

// c.req.raw is the Web Request, with the body bytes Strait signed.
app.post("/api/strait", (c) => strait(c.req.raw));

export default app;
