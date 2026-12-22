/** Runs a bundled Workers module in workerd, with no compatibility flags: no nodejs_compat. */
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";

const { STRAIT_SIGNING_SECRET, STRAIT_API_URL, STRAIT_CODE_VERSION } =
  process.env;
const worker = new Miniflare({
  modules: true,
  script: readFileSync(process.argv[2], "utf8"),
  compatibilityDate: "2025-09-01",
  bindings: { STRAIT_SIGNING_SECRET, STRAIT_API_URL, STRAIT_CODE_VERSION },
  host: "127.0.0.1",
  port: 0,
});
// workerd is a process of its own: it goes on when this one is killed.
process.on("SIGTERM", async () => {
  await worker.dispose();
  process.exit(0);
});
console.log("LISTENING", new URL(await worker.ready).port);
