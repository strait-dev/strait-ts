import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Asserts that every public sub-path resolves cleanly under raw Node ESM
 * AND raw CommonJS. Gated behind STRAIT_TEST_BUILD=1 so a vanilla
 * `bun test` run doesn't require a fresh build.
 *
 *   STRAIT_TEST_BUILD=1 bun run build && bun test
 */
const buildTestEnabled = process.env.STRAIT_TEST_BUILD === "1";
const describeIfBuild = buildTestEnabled ? describe : describe.skip;

type ExportEntry = {
  types?: string;
  bun?: string;
  import?: string;
  require?: string;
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
    if (entry.require) {
      test(`${key}: CJS file exists`, () => {
        expect(
          existsSync(resolve(process.cwd(), entry.require as string))
        ).toBe(true);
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

describeIfBuild("Node CJS resolution", () => {
  test("every public sub-path require()s under raw Node", () => {
    const requires = subpathExports
      .filter(({ entry }) => entry.require)
      .map(({ entry }) => `require(${JSON.stringify(entry.require as string)})`)
      .join("; ");
    const script = `${requires}; console.log("ok");`;
    const out = execFileSync("node", ["-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(out.trim()).toBe("ok");
  });
});
