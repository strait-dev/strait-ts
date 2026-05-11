// src/routes/api/strait/+server.ts
import { createClient } from "@strait/ts";
import { toSvelteKitHandler } from "@strait/ts/serve/sveltekit";

import { syncInventory } from "../_shared/sync-inventory";

const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
if (!STRAIT_SIGNING_SECRET) {
  throw new Error("STRAIT_SIGNING_SECRET env var is required");
}

export const POST = toSvelteKitHandler({
  signingSecret: STRAIT_SIGNING_SECRET,
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});
