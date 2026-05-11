import { createClient } from "@strait/ts";
import { toBunHandler } from "@strait/ts/serve/bun";

import { syncInventory } from "../_shared/sync-inventory";

const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
if (!STRAIT_SIGNING_SECRET) {
  throw new Error("STRAIT_SIGNING_SECRET env var is required");
}

const handler = toBunHandler({
  signingSecret: STRAIT_SIGNING_SECRET,
  jobs: [syncInventory],
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});

Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  fetch: (request) => {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/strait") {
      return handler(request);
    }
    return new Response("Not Found", { status: 404 });
  },
});
