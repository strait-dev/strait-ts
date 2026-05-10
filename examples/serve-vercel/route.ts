// app/api/strait/route.ts
import { createClient } from "@strait/ts";
import { toVercelHandler } from "@strait/ts/serve/vercel";

import { syncInventory } from "../_shared/sync-inventory";

export const POST = toVercelHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});
