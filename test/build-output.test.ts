import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Asserts that every public sub-path resolves cleanly under raw Node ESM and
 * that the package ships ESM only. Gated behind STRAIT_TEST_BUILD=1 so a vanilla
 * `bun test` run doesn't require a fresh build.
 *
 *   STRAIT_TEST_BUILD=1 bun run build && bun test
 */
const buildTestEnabled = process.env.STRAIT_TEST_BUILD === "1";
const describeIfBuild = buildTestEnabled ? describe : describe.skip;

type ExportEntry = {
  types?: string | undefined;
  bun?: string | undefined;
  import?: string | undefined;
  require?: string | undefined;
};

const pkg = JSON.parse(
  readFileSync(resolve(process.cwd(), "package.json"), "utf8")
) as { exports: Record<string, ExportEntry> };

const subpathExports = Object.entries(pkg.exports)
  .filter(([key]) => key !== "./package.json" && !key.endsWith("/_generated"))
  .map(([key, entry]) => ({ key, entry }));

describeIfBuild("dist file presence", () => {
  for (const { key, entry } of subpathExports) {
    if (entry.import) {
      test(`${key}: ESM file exists`, () => {
        expect(existsSync(resolve(process.cwd(), entry.import as string))).toBe(
          true
        );
      });
    }
  }
});

describeIfBuild("Node ESM resolution", () => {
  test("every public sub-path imports under raw Node", () => {
    const imports = subpathExports
      .filter(({ entry }) => entry.import)
      .map(
        ({ entry }) => `await import(${JSON.stringify(entry.import as string)})`
      )
      .join("; ");
    const script = `(async () => { ${imports}; console.log("ok"); })()`;
    const out = execFileSync("node", ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(out.trim()).toBe("ok");
  });
});

describe("ESM only", () => {
  test("no export has a require condition", () => {
    for (const { entry } of subpathExports) {
      expect(entry.require).toBeUndefined();
    }
  });
});
