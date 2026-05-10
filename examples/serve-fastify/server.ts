import Fastify from "fastify";
import rawBody from "fastify-raw-body";
import { createClient } from "@strait/ts";
import { toFastifyHandler } from "@strait/ts/serve/fastify";

import { syncInventory } from "../_shared/sync-inventory";

const app = Fastify({ logger: true });

await app.register(rawBody, { global: false, runFirst: true });

app.post(
  "/api/strait",
  { config: { rawBody: true } },
  toFastifyHandler({
    signingSecret: process.env.STRAIT_SIGNING_SECRET ?? "",
    jobs: [syncInventory],
    clientFactory: (jwt) =>
      createClient({
        baseUrl: "https://api.strait.dev",
        auth: { type: "runToken", token: jwt },
      }),
  })
);

await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
