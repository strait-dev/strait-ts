import { serve } from "@hono/node-server";
import { makeApp } from "./hono-app.js";

serve(
  { fetch: makeApp(process.env).fetch, port: 0, hostname: "127.0.0.1" },
  (address) => console.log("LISTENING", address.port)
);
