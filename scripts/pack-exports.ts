/**
 * The `bun` export condition points at `src/`, so this repo's tests, examples and workspace packages run the source.
 * The tarball ships `dist/` only, so the published `package.json` must not name `src/`.
 *
 *   bun scripts/pack-exports.ts strip     # prepack: drop every `bun` condition, keep a copy of package.json
 *   bun scripts/pack-exports.ts restore   # postpack: put the copy back
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path, Schema } from "effect";

const Target = Schema.Union([
  Schema.String,
  Schema.Record(Schema.String, Schema.String),
]);
const Exports = Schema.Record(Schema.String, Target);

/**
 * The `exports` field of a `package.json`: a path to a file, or conditions to files.
 *
 * @example
 * ```ts
 * const exports: Exports = { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } };
 * ```
 */
export type Exports = typeof Exports.Type;

const Manifest = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ exports: Exports }), [
    Schema.Record(Schema.String, Schema.Json),
  ])
);
const decodeManifest = Schema.decodeUnknownEffect(Manifest);
// Two-space indent, as the repository writes package.json.
const encodeManifest = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown, { space: 2 })
);

/**
 * The exports with every `bun` condition left out.
 *
 * @example
 * ```ts
 * publishedExports({ ".": { bun: "./src/index.ts", import: "./dist/index.js" } }); // { ".": { import: "./dist/index.js" } }
 * ```
 */
export const publishedExports = (exports: Exports): Exports =>
  Object.fromEntries(
    Object.entries(exports).map(([path, target]) => [
      path,
      typeof target === "string"
        ? target
        : Object.fromEntries(
            Object.entries(target).filter(([condition]) => condition !== "bun")
          ),
    ])
  );

const files = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  return {
    manifest: path.join(root, "package.json"),
    backup: path.join(root, "package.json.prepack"),
  };
});

const strip = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { manifest, backup } = yield* files;
  const text = yield* fs.readFileString(manifest);
  yield* fs.writeFileString(backup, text);
  const parsed = yield* decodeManifest(text);
  const json = yield* encodeManifest({
    ...parsed,
    exports: publishedExports(parsed.exports),
  });
  yield* fs.writeFileString(manifest, `${json}\n`);
});

const restore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { manifest, backup } = yield* files;
  yield* fs.writeFileString(manifest, yield* fs.readFileString(backup));
  yield* fs.remove(backup);
});

const COMMANDS: Readonly<Record<string, typeof strip>> = { strip, restore };

if (import.meta.main) {
  const [, , command = ""] = process.argv;
  const program =
    COMMANDS[command] ??
    Effect.die("Usage: bun scripts/pack-exports.ts strip|restore");
  BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
}
