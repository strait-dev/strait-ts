/**
 * The gates that read files: `any` and `unknown` in the public declarations (T3), and casts in what customers and
 * coding agents copy (T6).
 *
 * @module
 */
import { Effect, FileSystem, Path, Schema } from "effect";
import type { Failure } from "./known";
import type { Escape } from "./syntax";
import { codeBlocks, escapes, looseTypes } from "./syntax";
import { CheckTypesError } from "./workspace";

const Exceptions = Schema.Array(
  Schema.Struct({ reason: Schema.String, paths: Schema.Array(Schema.String) })
);
const readExceptions = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Exceptions)
);

const GENERATED = /^export (?:interface|type) (?<name>\w+)/gmu;
/** The bundler calls the second type of one name `Job$1`. */
const SECOND_NAME = /\$\d+(?=\.|$)/u;
const HASH = /-[0-9a-f]{8}(?=\.d\.ts$)/u;

/**
 * The names of `src/client/_generated/types.ts`: the REST API as its OpenAPI document describes it. An `unknown`
 * there is JSON the document gives no schema, so the declarations need no exception for each field.
 */
const generatedNames = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(
    path.join(root, "src/client/_generated/types.ts")
  );
  return new Set(
    [...text.matchAll(GENERATED)].map((match) => match.groups?.name ?? "")
  );
});

/**
 * T3: each `any` of a public type, and each `unknown` that `type-tests/public-unknown.json` gives no reason for. It
 * reads the declarations of both packed packages. A reason that no type needs any more ends the check.
 *
 * @example
 * ```ts
 * const failures = yield* declarationFailures(root, workspace);
 * ```
 */
export const declarationFailures = Effect.fn("declarationFailures")(function* (
  root: string,
  workspace: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const groups = yield* readExceptions(
    yield* fs.readFileString(path.join(root, "type-tests/public-unknown.json"))
  );
  const excused = new Set(groups.flatMap(({ paths }) => paths));
  const generated = yield* generatedNames(root);
  const used = new Set<string>();
  const failures = new Map<string, Failure>();
  for (const name of ["ts", "react"]) {
    const dist = path.join(workspace, "node_modules/@strait", name, "dist");
    const files = (yield* fs.readDirectory(dist, { recursive: true })).filter(
      (file) => file.endsWith(".d.ts")
    );
    for (const file of files) {
      const text = yield* fs.readFileString(path.join(dist, file));
      for (const loose of looseTypes(file, text)) {
        const [first = ""] = loose.path.replace(SECOND_NAME, "").split(".");
        if (loose.type === "unknown" && excused.has(loose.path)) {
          used.add(loose.path);
        } else if (loose.type === "any" || !generated.has(first)) {
          failures.set(`public.${loose.type}.${loose.path}`, {
            id: `public.${loose.type}.${loose.path}`,
            state: "public",
            place: `@strait/${name}/dist/${file.replace(HASH, "")}:${loose.line}`,
            detail: `a public type shows ${loose.type}: give it a type, or a reason in type-tests/public-unknown.json`,
          });
        }
      }
    }
  }
  const unused = [...excused].filter((one) => !used.has(one));
  if (unused.length > 0) {
    return yield* CheckTypesError.make({
      message: `No public type needs these exceptions any more. Remove them from type-tests/public-unknown.json:\n${unused.join("\n")}`,
    });
  }
  return [...failures.values()];
});

/** What customers and coding agents copy: guides, templates, examples and the agent tasks. */
const COPIED = [
  "README.md",
  "AGENTS.md",
  "docs",
  "examples",
  "packages/create-strait/README.md",
  "packages/create-strait/templates",
  "evals/agents/shared",
  "evals/agents/start",
  "evals/agents/tasks",
] as const;

const READ = /\.(?:md|tsx?)$/u;
/** `docs/api` is generated. `migrate-v1/start` is a 0.6 project on purpose: the task is to replace its code. */
const LEFT_OUT =
  /node_modules|^docs\/api\/|^evals\/agents\/tasks\/migrate-v1\/start\//u;

/**
 * T6: how many casts, `any` and `@ts-` comments each copied file has. The number is part of the state, so a file
 * that is known to have casts cannot get one more.
 *
 * @example
 * ```ts
 * const failures = yield* castFailures(root);
 * ```
 */
export const castFailures = Effect.fn("castFailures")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files: string[] = [];
  for (const place of COPIED) {
    if (READ.test(place)) {
      files.push(place);
      continue;
    }
    const names = yield* fs.readDirectory(path.join(root, place), {
      recursive: true,
    });
    files.push(...names.map((name) => path.join(place, name)));
  }
  const failures: Failure[] = [];
  for (const file of files.filter(
    (name) => READ.test(name) && !LEFT_OUT.test(name)
  )) {
    const text = yield* fs.readFileString(path.join(root, file));
    const blocks = file.endsWith(".md")
      ? codeBlocks(text)
      : [{ line: 1, code: text, extension: "", fragment: false }];
    const found: Escape[] = blocks.flatMap(
      ({ code, extension, fragment, line }) =>
        escapes(`${file}${extension}`, code, fragment).map((one) => ({
          ...one,
          line: one.line + line - 1,
        }))
    );
    const [first] = found;
    if (first !== undefined) {
      failures.push({
        id: `casts.${file}`,
        state: `${found.length}`,
        place: `${file}:${first.line}`,
        detail: found
          .map(({ line, text: cast }) => `${line}: ${cast}`)
          .join("; "),
      });
    }
  }
  return failures;
});
