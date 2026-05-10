import { createClient } from "@strait/ts";
import { toLambdaHandler } from "@strait/ts/serve/lambda";

import { syncInventory } from "../_shared/sync-inventory";

export const handler = toLambdaHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});
