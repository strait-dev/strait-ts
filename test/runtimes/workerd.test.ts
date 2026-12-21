// SDK-043: the core suite on Cloudflare Workers, in workerd through Miniflare (run by Node, as wrangler
// runs it), as an ES module worker with no compatibility flags: no nodejs_compat, so a Node API in the
// bundle fails here.
import { pathToFileURL } from "node:url";
import {
  bundleSuite,
  declareSuite,
  NODE,
  reportsOf,
  resolvePackage,
  runScript,
  tempFile,
} from "./harness";

const miniflare = resolvePackage("miniflare");

const runner = (worker: string) => `
import { readFileSync } from "node:fs";
import { Miniflare } from ${JSON.stringify(pathToFileURL(miniflare ?? "").href)};
const worker = new Miniflare({
  modules: true,
  script: readFileSync(${JSON.stringify(worker)}, "utf8"),
  compatibilityDate: "2025-09-01",
});
try {
  const response = await worker.dispatchFetch("http://localhost/");
  console.log(await response.text());
} finally {
  await worker.dispose();
}
`;

declareSuite(
  "SDK-043",
  "workerd",
  await reportsOf(miniflare !== undefined && NODE !== null, async () => {
    const worker = tempFile("worker.mjs", await bundleSuite("worker"));
    return runScript([NODE ?? "node", tempFile("run.mjs", runner(worker))]);
  }),
  "bun add --no-save miniflare@4, with node on PATH"
);
