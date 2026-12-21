/**
 * The tarball: every path the published `package.json` names is in it, and no export condition points at `src/`,
 * which the tarball does not ship. The guides for coding agents ship too. Packs with `bun pm pack`, so it needs `dist/` and runs with STRAIT_TEST_BUILD=1,
 * like the build-output test.
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GUIDES, unlinkedGuides } from "../scripts/llms";
import { publishedExports } from "../scripts/pack-exports";

const ROOT = resolve(import.meta.dir, "..");
const built = process.env.STRAIT_TEST_BUILD === "1";
const PACKAGE_PREFIX = /^package\//u;

const targetsOf = (
  exports: Record<string, Record<string, string> | string>
): string[] =>
  Object.values(exports).flatMap((target) =>
    typeof target === "string" ? [target] : Object.values(target)
  );

describe("the published package", () => {
  test("publishedExports drops only the bun condition", () => {
    expect(
      publishedExports({
        ".": {
          types: "./dist/index.d.ts",
          bun: "./src/index.ts",
          import: "./dist/index.js",
        },
        "./package.json": "./package.json",
      })
    ).toEqual({
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
      "./package.json": "./package.json",
    });
  });

  test("llms.txt links every guide that ships", async () => {
    const index = await readFile(join(ROOT, "llms.txt"), "utf8");
    expect(unlinkedGuides(index, GUIDES)).toEqual([]);
  });

  test.skipIf(!built)(
    "every export of the packed package.json is a file of the tarball, and none is in src/",
    async () => {
      const out = await mkdtemp(join(tmpdir(), "strait-pack-"));
      try {
        const packed = spawnSync(
          "bun",
          ["pm", "pack", "--destination", out, "--quiet"],
          {
            cwd: ROOT,
          }
        );
        expect(packed.status).toBe(0);
        const tarball = join(
          out,
          packed.stdout
            .toString()
            .trim()
            .split("\n")
            .at(-1)
            ?.split("/")
            .at(-1) ?? ""
        );
        const listed = spawnSync("tar", ["tzf", tarball])
          .stdout.toString()
          .split("\n");
        const files = new Set(
          listed.map((line) => line.replace(PACKAGE_PREFIX, "./"))
        );
        spawnSync("tar", ["xzf", tarball, "-C", out, "package/package.json"]);
        const manifest = JSON.parse(
          await readFile(join(out, "package/package.json"), "utf8")
        ) as {
          exports: Record<string, Record<string, string> | string>;
        };
        const targets = targetsOf(manifest.exports);
        expect(targets.filter((target) => target.startsWith("./src/"))).toEqual(
          []
        );
        expect(targets.filter((target) => !files.has(target))).toEqual([]);
        // What a coding agent reads in node_modules/@strait/ts.
        const guides = [
          "./AGENTS.md",
          "./llms.txt",
          "./llms-full.txt",
          ...GUIDES.map((file) => `./${file}`),
        ];
        expect(guides.filter((file) => !files.has(file))).toEqual([]);
        // The repository's own package.json keeps the bun condition for its tests and workspaces.
        const source = JSON.parse(
          await readFile(join(ROOT, "package.json"), "utf8")
        ) as {
          exports: Record<string, Record<string, string> | string>;
        };
        expect(
          targetsOf(source.exports).some((target) =>
            target.startsWith("./src/")
          )
        ).toBe(true);
      } finally {
        await rm(out, { recursive: true, force: true });
      }
    }
  );
});
