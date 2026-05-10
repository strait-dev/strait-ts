// src/worker.ts
import { createClient } from "@strait/ts";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

import { syncInventory } from "../_shared/sync-inventory";

type Env = {
  STRAIT_SIGNING_SECRET: string;
};

const handler = (env: Env) =>
  toCloudflareHandler({
    signingSecret: env.STRAIT_SIGNING_SECRET,
    jobs: [syncInventory],
    clientFactory: (jwt) =>
      createClient({
        baseUrl: "https://api.strait.dev",
        auth: { type: "runToken", token: jwt },
      }),
  });

export default {
  fetch: (request: Request, env: Env) => handler(env)(request),
};
