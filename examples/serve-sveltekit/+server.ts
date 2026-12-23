// src/routes/api/strait/+server.ts
import { env } from "$env/dynamic/private";
import { toSvelteKitHandler } from "@strait/ts/serve/sveltekit";

import { syncInventory } from "../_shared/sync-inventory";

export const POST = toSvelteKitHandler({
  jobs: [syncInventory],
  signingSecret: env.STRAIT_SIGNING_SECRET,
});
