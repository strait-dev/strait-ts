// src/routes/api/strait/+server.ts
import { createClient } from "@strait/ts";
import { toSvelteKitHandler } from "@strait/ts/serve/sveltekit";

import { syncInventory } from "../_shared/sync-inventory";

export const POST = toSvelteKitHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});
