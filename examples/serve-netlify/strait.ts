// netlify/functions/strait.ts
import { createClient } from "@strait/ts";
import { toNetlifyHandler } from "@strait/ts/serve/netlify";

import { syncInventory } from "../_shared/sync-inventory";

export const handler = toNetlifyHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});
