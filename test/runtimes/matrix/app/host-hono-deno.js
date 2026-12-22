import { makeApp } from "./hono-app.js";

const { Deno } = globalThis;
Deno.serve(
  {
    port: 0,
    hostname: "127.0.0.1",
    onListen: ({ port }) => console.log("LISTENING", port),
  },
  makeApp(Deno.env.toObject()).fetch
);
