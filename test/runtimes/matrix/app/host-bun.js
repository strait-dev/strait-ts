import { serve } from "@strait/ts/serve";
import { serve as bunServe } from "bun";
import { optionsFrom } from "./definitions.js";

const server = bunServe({
  port: 0,
  hostname: "127.0.0.1",
  routes: { "/api/strait": { POST: serve(optionsFrom(process.env)) } },
});
console.log("LISTENING", server.port);
