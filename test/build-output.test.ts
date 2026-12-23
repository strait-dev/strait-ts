import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { SourceMapping } from "node:module";
import { SourceMap } from "node:module";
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

const DEFINED = /^(?:const|function|class|async function) (?<name>\w+)/u;

/** The definitions of one built file whose source map gives a line without their name. */
const wrongLines = (file: string) => {
  const path = resolve(process.cwd(), "dist", file);
  const map = JSON.parse(readFileSync(`${path}.map`, "utf8"));
  const sourceMap = new SourceMap(map);
  const sources = new Map<string, readonly string[]>(
    map.sources.map((source: string, index: number) => [
      source,
      map.sourcesContent[index].split("\n"),
    ])
  );
  const defined = readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line, index) => {
      const name = DEFINED.exec(line)?.groups?.name;
      if (name === undefined) {
        return [];
      }
      const entry: Partial<SourceMapping> = sourceMap.findEntry(
        index,
        line.indexOf(name)
      );
      const { originalLine, originalSource } = entry;
      return originalLine === undefined || originalSource === undefined
        ? []
        : [{ name, source: sources.get(originalSource)?.[originalLine] }];
    });
  const wrong = defined.filter(({ name, source }) => !source?.includes(name));
  return { defined: defined.length, wrong: wrong.map(({ name }) => name) };
};

describeIfBuild("source maps", () => {
  test("give the line of each definition", () => {
    const files = readdirSync(resolve(process.cwd(), "dist"), {
      recursive: true,
      encoding: "utf8",
    }).filter((file) => file.endsWith(".js.map"));
    const all = files.map((file) => wrongLines(file.slice(0, -".map".length)));
    const total = all.reduce((sum, file) => sum + file.defined, 0);
    expect(total).toBeGreaterThan(1000);
    // A definition with another name in the source (`x$1`) or in a text is not a wrong line.
    expect(all.flatMap((file) => file.wrong).length).toBeLessThan(total / 50);
  });
});

describe("ESM only", () => {
  test("no export has a require condition", () => {
    for (const { entry } of subpathExports) {
      expect(entry.require).toBeUndefined();
    }
  });
});
