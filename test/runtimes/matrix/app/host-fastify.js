import { toFastifyPlugin } from "@strait/ts/serve/fastify";
import fastify from "fastify";
import { optionsFrom } from "./definitions.js";

const app = fastify();
app.register(toFastifyPlugin(optionsFrom(process.env)), {
  prefix: "/api/strait",
});
await app.listen({ port: 0, host: "127.0.0.1" });
console.log("LISTENING", app.server.address().port);
