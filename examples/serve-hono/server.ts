import { Hono } from "hono";
import { createClient } from "@strait/ts";
import { toHonoHandler } from "@strait/ts/serve/hono";

import { syncInventory } from "../_shared/sync-inventory";

const app = new Hono();

app.post(
  "/api/strait",
  toHonoHandler({
    signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
    jobs: [syncInventory],
    clientFactory: (jwt) =>
      createClient({
        baseUrl: "https://api.strait.dev",
        auth: { type: "runToken", token: jwt },
      }),
  })
);

export default app;
