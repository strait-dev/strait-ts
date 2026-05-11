import express from "express";
import { createClient } from "@strait/ts";
import { toExpressHandler } from "@strait/ts/serve/express";

import { syncInventory } from "../_shared/sync-inventory";

const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
if (!STRAIT_SIGNING_SECRET) {
  throw new Error("STRAIT_SIGNING_SECRET env var is required");
}

const app = express();

app.post(
  "/api/strait",
  toExpressHandler({
    signingSecret: STRAIT_SIGNING_SECRET,
    jobs: [syncInventory],
    clientFactory: (jwt) =>
      createClient({
        baseUrl: "https://api.strait.dev",
        auth: { type: "runToken", token: jwt },
      }),
  })
);

app.listen(3000, () => {
  console.log("Strait worker listening on :3000");
});
