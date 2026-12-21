import Fastify from "fastify";
import { toFastifyPlugin } from "@strait/ts/serve/fastify";

import { syncInventory } from "../_shared/sync-inventory";

const app = Fastify({ logger: true });

// The plugin reads the raw body inside its own prefix, so the rest of the app keeps
// Fastify's JSON parser. It reads STRAIT_SIGNING_SECRET from the environment.
await app.register(toFastifyPlugin({ jobs: [syncInventory] }), {
  prefix: "/api/strait",
});

await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
