import { serve } from "bun";
import { makeApp } from "./hono-app.js";

const { fetch } = makeApp(process.env);
const server = serve({ port: 0, hostname: "127.0.0.1", fetch });
console.log("LISTENING", server.port);
