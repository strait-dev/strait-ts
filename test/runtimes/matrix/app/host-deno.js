import { serve } from "@strait/ts/serve";
import { optionsFrom } from "./definitions.js";

const { Deno } = globalThis;
Deno.serve(
  {
    port: 0,
    hostname: "127.0.0.1",
    onListen: ({ port }) => console.log("LISTENING", port),
  },
  serve(optionsFrom(Deno.env.toObject()))
);
