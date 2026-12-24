/**
 * The guide from 0.7 to 0.8, tried: `before/` is an app on the published 0.7.2 and `after/` is the same app moved by
 * following `docs/migrate-0.8.md` alone. `bun run typecheck` compiles both, and their own tests run on both.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveCodeVersion as resolveBefore } from "strait-ts-0.7.2";
import ts from "typescript-oldest";
import { resolveCodeVersion } from "../../src/node/index";
import { chargeCard } from "./after/jobs";
import { checkout } from "./after/workflows";
import { chargeCard as chargeCardBefore } from "./before/jobs";
import { checkoutSettings } from "./before/register";

const ROOT = join(import.meta.dir, "../..");
const PUBLISHED = join(ROOT, "node_modules/strait-ts-0.7.2/dist");

/** The entries of 0.7.2, with the file that has each of them here. */
const ENTRIES = {
  "index.d.ts": "src/index.ts",
  "effect/index.d.ts": "src/effect/index.ts",
  "node/index.d.ts": "src/node/index.ts",
  "ai/index.d.ts": "src/ai/index.ts",
  "otel.d.ts": "src/otel.ts",
  "serve/index.d.ts": "src/serve/index.ts",
  "serve/cloudflare.d.ts": "src/serve/cloudflare.ts",
  "serve/lambda.d.ts": "src/serve/lambda.ts",
  "serve/express.d.ts": "src/serve/express.ts",
  "serve/next-pages.d.ts": "src/serve/next-pages.ts",
  "serve/sveltekit.d.ts": "src/serve/sveltekit.ts",
  "serve/fastify.d.ts": "src/serve/fastify.ts",
  "worker/index.d.ts": "src/worker/index.ts",
  "testing/index.d.ts": "src/testing/index.ts",
} as const;

describe("docs/migrate-0.8.md", () => {
  test("names every export of 0.7.2 that its entry no longer has", () => {
    const pairs = Object.entries(ENTRIES).map(
      ([before, now]) => [join(PUBLISHED, before), join(ROOT, now)] as const
    );
    const program = ts.createProgram(pairs.flat(), {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2023,
      types: [],
    });
    const checker = program.getTypeChecker();
    const exportsOf = (file: string): readonly string[] => {
      const source = program.getSourceFile(file);
      const module = source && checker.getSymbolAtLocation(source);
      const names = module && checker.getExportsOfModule(module);
      expect(names?.length, file).toBeGreaterThan(0);
      return (names ?? []).map(({ name }) => name);
    };
    const guide = readFileSync(join(ROOT, "docs/migrate-0.8.md"), "utf8");
    const words = new Set(guide.match(/\w+/gu));
    const gone = pairs.flatMap(([before, now]) => {
      const still = new Set(exportsOf(now));
      return exportsOf(before).filter((name) => !still.has(name));
    });
    expect(gone.length).toBeGreaterThan(50);
    expect(gone.filter((name) => !words.has(name))).toEqual([]);
    // It reads the types of two versions, which takes seconds on a busy machine.
  }, 60_000);

  test("the moved definitions keep the code version, with the settings of register in the code", async () => {
    expect(
      await resolveCodeVersion({ jobs: [chargeCard], workflows: [checkout] })
    ).toBe(
      await resolveBefore({
        jobs: [chargeCardBefore],
        workflows: [checkoutSettings],
      })
    );
  });
});
