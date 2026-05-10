import express from "express";
import { createClient } from "@strait/ts";
import { toExpressHandler } from "@strait/ts/serve/express";

import { syncInventory } from "../_shared/sync-inventory";

const app = express();

app.post(
  "/api/strait",
  toExpressHandler({
    signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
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
