// SDK-045 and SDK-046: the core and edge entries bundle with no Node module, and serve() plus the
// verifier stay under the Edge size budget.
import { describe, expect, test } from "bun:test";
import { builtinModules } from "node:module";
import type { BuildMetafile } from "bun";
import { build, gzipSync } from "bun";
import { rolldown } from "rolldown";

/** The entries that must run on every runtime: the root, the verifier, the browser route, serve() and its Web hosts. */
const EDGE_ENTRIES = [
  "src/index.ts",
  "src/verify/index.ts",
  "src/browser-route/index.ts",
  "src/serve/index.ts",
  "src/serve/cloudflare.ts",
  "src/serve/sveltekit.ts",
  "src/serve/lambda.ts",
] as const;

/**
 * The gzip size of serve() and the verifier, minified for the browser, in bytes: measured at 59_938 when
 * this budget was set (PR 5 of P8), plus 10%. Raised in PR 7b of P8 to 71_987 measured, plus 10%: the
 * describe call answers the JSON Schema of each job and workflow, and the code version hashes the same
 * definitions on every runtime, so Effect's JSON Schema writer is in serve() now. Raised in PR 11 of P8, when
 * serve() began to run workflows (the workflow core, its wire schemas and the HTTP intake), to the 87_815
 * measured then, plus 10%. Raised by 103 bytes for checkDeploy, with 11 bytes left: the workflow core keeps which
 * saved step the code did not fit, beside the text it had. It is measured with rolldown, the bundler tsdown builds the package with, pinned by
 * the lockfile, so the number does not move with the Bun version. Raised in phase 3 of 0.8.0 by the bytes of
 * the settings: the describe answer and the code version hash have the settings and the schedules that code sets, so
 * the module that checks them and gives their wire form is in serve() now. No code of `register` is, which the test
 * below checks. Raised by 300 bytes for the body reader that counts, of which 159 were needed. Raised
 * by 100 bytes in 0.8.3 for the error of a missing STRAIT_API_URL, of which 31 were needed. Raise it only with a reason in the commit.
 */
const SERVE_GZIP_BUDGET = 98_500;

const NODE_BUILTINS = new Set(builtinModules);

const isNodeModule = (specifier: string) =>
  specifier.startsWith("node:") ||
  NODE_BUILTINS.has(specifier.split("/")[0] ?? "");

const root = new URL("../../", import.meta.url).pathname;

const bundle = async (
  entry: string,
  options: {
    readonly minify?: boolean;
    readonly target?: "browser" | "node";
  } = {}
) => {
  const result = await build({
    entrypoints: [`${root}${entry}`],
    target: options.target ?? "browser",
    metafile: true,
  });
  expect(result.success).toBe(true);
  const [output] = result.outputs;
  if (output === undefined || result.metafile === undefined) {
    throw new Error(`${entry} built no output`);
  }
  return { code: await output.text(), metafile: result.metafile };
};

const nodeImportsOf = (metafile: BuildMetafile) =>
  Object.entries(metafile.inputs).flatMap(([input, { imports }]) =>
    imports
      .map((entry) => entry.original ?? entry.path)
      .filter(isNodeModule)
      .map((specifier) => `${input} imports ${specifier}`)
  );

describe("SDK-045: the core bundle contains no node: import", () => {
  for (const entry of EDGE_ENTRIES) {
    test(`SDK-045: ${entry} and every module it pulls in import no Node module`, async () => {
      const { code, metafile } = await bundle(entry);
      expect(Object.keys(metafile.inputs).length).toBeGreaterThan(1);
      expect(nodeImportsOf(metafile)).toEqual([]);
      expect(code).not.toContain('from "node:');
    });
  }

  test("SDK-045: the scan catches a Node module when one is there", async () => {
    // The browser target would swap in a polyfill and hide it, so the control builds for Node.
    const { metafile } = await bundle("src/node/bundle.ts", {
      target: "node",
    });
    expect(nodeImportsOf(metafile).length).toBeGreaterThan(0);
  });
});

/** What only `register` needs: its calls, its plan and its comparison. */
const REGISTER_ONLY = /src\/register\/(?:api|core|diff)\.ts$/u;

describe("SDK-046: serve() runs under the Edge size budget", () => {
  test(`SDK-046: serve() and the verifier are at most ${SERVE_GZIP_BUDGET} bytes gzipped`, async () => {
    const graph = await rolldown({
      input: `${root}src/serve/index.ts`,
      platform: "browser",
      logLevel: "silent",
    });
    const { output } = await graph.generate({ format: "esm", minify: true });
    await graph.close();
    const code = output
      .flatMap((file) => (file.type === "chunk" ? [file.code] : []))
      .join("\n");
    expect(gzipSync(code).length).toBeLessThanOrEqual(SERVE_GZIP_BUDGET);
    const modules = output.flatMap((file) =>
      file.type === "chunk"
        ? Object.entries(file.modules)
            .filter(([, { code: kept }]) => (kept ?? "") !== "")
            .map(([module]) => module)
        : []
    );
    expect(modules.join("\n")).toContain("src/definition/settings.ts");
    expect(modules.filter((module) => REGISTER_ONLY.test(module))).toEqual([]);
  });
});

/** What only the worker needs: its own code, and the gRPC and protobuf packages. */
const WORKER_ONLY =
  /(?:^|\/)src\/worker\/|node_modules\/(?:@bufbuild|@connectrpc)\//u;

const workerModulesOf = (metafile: BuildMetafile) =>
  Object.keys(metafile.inputs).filter((input) => WORKER_ONLY.test(input));

describe("a tool is defined without the packages of the worker", () => {
  test("an app that imports defineTool from the root loads no gRPC, protobuf or worker module", async () => {
    const { metafile } = await bundle("test/runtimes/tool-app.ts");
    const inputs = Object.keys(metafile.inputs);
    expect(inputs.some((input) => input.endsWith("src/tools/define.ts"))).toBe(
      true
    );
    expect(workerModulesOf(metafile)).toEqual([]);
  });

  test("the scan finds the packages of the worker in the worker entry", async () => {
    const { metafile } = await bundle("src/worker/index.ts", {
      target: "node",
    });
    const found = workerModulesOf(metafile).join("\n");
    expect(found).toContain("src/worker/");
    expect(found).toContain("@bufbuild");
    expect(found).toContain("@connectrpc");
  });
});
