import { describe, expect, test } from "bun:test";
import { mkdtemp, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempDirs: string[] = [];

const createTempDir = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "strait-treeshake-"));
  tempDirs.push(directory);
  return directory;
};

const bundleAndMeasure = async (
  entryCode: string,
  label: string
): Promise<number> => {
  const directory = await createTempDir();
  const entryPath = join(directory, "entry.ts");
  const outPath = join(directory, "out.js");

  await writeFile(entryPath, entryCode, "utf-8");

  const result = await globalThis.Bun.build({
    entrypoints: [entryPath],
    outdir: directory,
    naming: "out.js",
    minify: true,
    target: "node",
    external: ["effect", "@effect/*", "xstate", "ai", "@ai-sdk/*", "yaml"],
  });

  if (!result.success) {
    throw new Error(
      `Bundle failed for ${label}: ${result.logs.map(String).join("\n")}`
    );
  }

  const stats = await stat(outPath);
  return stats.size;
};

describe("tree-shaking", () => {
  test("minimal import produces a smaller bundle than full import", async () => {
    const srcRoot = join(import.meta.dir, "..", "src");

    const minimalSize = await bundleAndMeasure(
      `import { createClient } from "${srcRoot}/client";\nconsole.log(createClient);`,
      "minimal"
    );

    const fullSize = await bundleAndMeasure(
      `import { createClient } from "${srcRoot}/index";\nimport { runMachine } from "${srcRoot}/fsm/index";\nimport { createStraitProvider } from "${srcRoot}/ai/index";\nconsole.log(createClient, runMachine, createStraitProvider);`,
      "full"
    );

    // The full import should be meaningfully larger than the minimal one
    expect(fullSize).toBeGreaterThan(minimalSize);

    // The minimal bundle should not contain FSM or AI module code
    // (we can't check content directly with minification, but size difference suffices)
    expect(fullSize - minimalSize).toBeGreaterThan(100);
  });
});
