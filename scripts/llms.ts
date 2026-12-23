/**
 * Writes `llms-full.txt` at the package root, for coding agents that read the installed package.
 *
 *   bun scripts/llms.ts
 *
 * `llms.txt` is written by hand: a link to each guide, in the format of llmstxt.org. The API is in `AGENTS.md` alone.
 * `llms-full.txt` is `llms.txt`, then `AGENTS.md`, then every guide of {@link GUIDES} in that order. The script fails
 * when `llms.txt` does not link a guide. `bun run build` runs it; `llms-full.txt` is generated, not committed.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path } from "effect";

/**
 * The guides that ship in the package, in reading order. Contributor documents (architecture, contracts, release,
 * ADRs) stay out of `llms-full.txt`.
 *
 * @example
 * ```ts
 * const links = GUIDES.map((file) => `./${file}`);
 * ```
 */
export const GUIDES: readonly string[] = [
  "docs/authoring.md",
  "docs/client.md",
  "docs/register.md",
  "docs/serve.md",
  "docs/worker.md",
  "docs/workflows.md",
  "docs/agents.md",
  "docs/testing.md",
  "docs/lint.md",
  "docs/check-deploy.md",
  "docs/react.md",
  "docs/schema-adapters.md",
  "docs/effect.md",
  "docs/compatibility.md",
  "docs/migrate-0.8.md",
  "docs/migrate-0.7.md",
];

/**
 * The guides `llms.txt` does not link.
 *
 * @example
 * ```ts
 * const missing = unlinkedGuides("- [docs/serve.md](./docs/serve.md): Serve.", GUIDES);
 * ```
 */
export const unlinkedGuides = (
  index: string,
  guides: readonly string[]
): readonly string[] =>
  guides.filter((file) => !index.includes(`](./${file})`));

const write = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dir, "..");
  const index = yield* fs.readFileString(path.join(root, "llms.txt"));
  const missing = unlinkedGuides(index, GUIDES);
  if (missing.length > 0) {
    return yield* Effect.die(
      `llms.txt does not link ${missing.join(", ")}. Add a line to its Docs section.`
    );
  }
  const read = (file: string) =>
    fs
      .readFileString(path.join(root, file))
      .pipe(Effect.map((text) => `<!-- ${file} -->\n\n${text.trim()}\n`));
  const parts = yield* Effect.forEach(
    ["llms.txt", "AGENTS.md", ...GUIDES],
    read,
    { concurrency: "unbounded" }
  );
  yield* fs.writeFileString(path.join(root, "llms-full.txt"), parts.join("\n"));
});

if (import.meta.main) {
  BunRuntime.runMain(write.pipe(Effect.provide(BunServices.layer)));
}
