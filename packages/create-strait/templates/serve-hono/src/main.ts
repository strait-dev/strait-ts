import { serve } from "@strait/ts/serve";
import { Hono } from "hono";

import { jobs } from "./jobs";

// serve() reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it outside development.
const strait = serve({ jobs });

const app = new Hono();

app.get("/", (c) => c.text("Strait serve handler: POST /api/strait"));
app.post("/api/strait", (c) => strait(c.req.raw));

export default app;
