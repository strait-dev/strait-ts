/**
 * Runs the core suite of `suite.ts` on a runtime and declares one test per case. Each runtime gets the
 * same bundle: `Bun.build` with the browser target, so no runtime gets a Node shim it would not have in
 * production. A runtime that is not installed is skipped, unless `STRAIT_RUNTIMES_REQUIRED=1`, which the
 * Boat sandbox and CI set so a missing runtime fails instead of passing quietly.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, resolveSync, spawn, which } from "bun";
import type { CaseReport } from "./suite";
import { CASE_NAMES } from "./suite";

/** The shapes the suite is bundled in: a script, a Workers module, or an edge-runtime fetch listener. */
export type SuiteShape = "script" | "worker" | "edge";

const REQUIRED = process.env.STRAIT_RUNTIMES_REQUIRED === "1";

/** Bundles the suite in one shape for the browser target and returns the code. */
export const bundleSuite = async (shape: SuiteShape): Promise<string> => {
  const result = await build({
    entrypoints: [new URL(`./entries/${shape}.ts`, import.meta.url).pathname],
    target: "browser",
    format: shape === "edge" ? "iife" : "esm",
    // A classic script cannot hold `import.meta` (Effect's ConfigProvider.fromEnv reads `import.meta?.env`).
    // Next.js rewrites it when it bundles an Edge Function; this does the same for the edge-runtime script.
    ...(shape === "edge" ? { define: { "import.meta": "{}" } } : {}),
  });
  if (!result.success) {
    throw new AggregateError(result.logs, `the ${shape} bundle failed`);
  }
  const [output] = result.outputs;
  if (output === undefined) {
    throw new Error(`the ${shape} bundle has no output`);
  }
  return output.text();
};

/** Writes `content` to a new temporary file and returns its path. */
export const tempFile = (name: string, content: string): string => {
  const path = join(mkdtempSync(join(tmpdir(), "strait-runtimes-")), name);
  writeFileSync(path, content);
  return path;
};

/** Writes the script bundle to a temporary `.mjs` file and returns its path. */
export const scriptFile = async (): Promise<string> =>
  tempFile("suite.mjs", await bundleSuite("script"));

/** The `node` binary, which also hosts Miniflare and edge-runtime: both are Node programs. */
export const NODE = which("node");

/** The resolved entry of an optional runner package (`miniflare`, `edge-runtime`), or `undefined`. */
export const resolvePackage = (name: string): string | undefined => {
  try {
    return resolveSync(name, new URL("../../", import.meta.url).pathname);
  } catch {
    return undefined;
  }
};

/** Runs a command that prints the suite's reports as its last stdout line. */
export const runScript = async (
  command: readonly string[]
): Promise<readonly CaseReport[]> => {
  const child = spawn([...command], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const last = stdout.trim().split("\n").at(-1) ?? "";
  if (code !== 0 || !last.startsWith("[")) {
    throw new Error(
      `${command.join(" ")} exited ${code}\nstdout: ${stdout}\nstderr: ${stderr}`
    );
  }
  return JSON.parse(last) as readonly CaseReport[];
};

/**
 * Declares the suite's tests for one runtime. `reports` is `undefined` when the runtime is not installed:
 * the tests are skipped then, or fail under `STRAIT_RUNTIMES_REQUIRED=1`.
 */
export const declareSuite = (
  row: string,
  runtime: string,
  reports: readonly CaseReport[] | undefined,
  missing: string
): void => {
  if (reports === undefined && REQUIRED) {
    test(`${row}: ${runtime} is installed`, () => {
      throw new Error(`${runtime} is not installed: ${missing}`);
    });
    return;
  }
  test.skipIf(reports === undefined)(
    `${row}: the core suite runs every case on ${runtime}`,
    () => {
      expect(reports?.map((report) => report.name)).toEqual([...CASE_NAMES]);
    }
  );
  for (const name of CASE_NAMES) {
    test.skipIf(reports === undefined)(`${row} on ${runtime}: ${name}`, () => {
      expect(reports?.find((report) => report.name === name)).toEqual({
        name,
        ok: true,
      });
    });
  }
};

/** Runs `load` when the runtime is there, and keeps a load failure as a failing report for every case. */
export const reportsOf = async (
  available: boolean,
  load: () => Promise<readonly CaseReport[]>
): Promise<readonly CaseReport[] | undefined> => {
  if (!available) {
    return undefined;
  }
  try {
    return await load();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return CASE_NAMES.map((name) => ({ name, ok: false, error: message }));
  }
};
