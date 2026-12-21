// SDK-044: the core suite on Vercel Edge, in edge-runtime (the runtime `next dev` and Vercel use to run
// Edge Functions, hosted by Node), as a fetch listener script.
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

const edgeRuntime = resolvePackage("edge-runtime");

const runner = (script: string) => `
import { readFileSync } from "node:fs";
import { EdgeRuntime } from ${JSON.stringify(pathToFileURL(edgeRuntime ?? "").href)};
const runtime = new EdgeRuntime({ initialCode: readFileSync(${JSON.stringify(script)}, "utf8") });
const response = await runtime.dispatchFetch("http://localhost/");
console.log(await response.text());
`;

declareSuite(
  "SDK-044",
  "edge-runtime",
  await reportsOf(edgeRuntime !== undefined && NODE !== null, async () => {
    const script = tempFile("edge.js", await bundleSuite("edge"));
    return runScript([NODE ?? "node", tempFile("run.mjs", runner(script))]);
  }),
  "bun add --no-save edge-runtime, with node on PATH"
);
