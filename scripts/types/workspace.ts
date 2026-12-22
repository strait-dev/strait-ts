/**
 * The project the type gates compile: a directory outside the repository with the packed `@strait/ts` and
 * `@strait/react`, as a customer installs them, and links to the few packages an app names. Nothing else of the
 * repository resolves there, so a missing dependency shows.
 *
 * @module
 */
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Diagnostic } from "./cases";
import { EXACT_TYPES, parseCases, readDiagnostics } from "./cases";

/**
 * Why the gates could not run. It is not a failed gate.
 *
 * @example
 * ```ts
 * const error = CheckTypesError.make({ message: "tsdown failed" });
 * ```
 */
export class CheckTypesError extends Schema.TaggedError<
  CheckTypesError,
  { readonly brand: unique symbol }
>()("CheckTypesError", { message: Schema.String }) {}

const encodeJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

/** The packages a customer's app names, with the peers of the SDK. */
const LINKED = [
  "@bufbuild",
  "@connectrpc",
  "@tanstack",
  "@types/bun",
  "@types/node",
  "@types/react",
  "@ai-sdk",
  "@opentelemetry",
  "ai",
  "arktype",
  "effect",
  "fastify",
  "hono",
  "react",
  "valibot",
  "zod",
] as const;

/** Every flag of T7 but `declaration`, which each project sets. */
const STRICT = {
  strict: true,
  exactOptionalPropertyTypes: true,
  noUncheckedIndexedAccess: true,
  module: "ESNext",
  moduleResolution: "Bundler",
  moduleDetection: "force",
  target: "ES2022",
  lib: ["ES2022", "DOM", "DOM.Iterable"],
  jsx: "react-jsx",
} as const;

/** A project of the workspace: its directory, the files the compiler starts from, and its own options. */
interface Project {
  readonly include: readonly string[];
  readonly name: string;
  readonly options: Readonly<Record<string, unknown>>;
}

const STRICT_LIBRARIES = {
  types: ["node"],
  skipLibCheck: false,
  noEmit: true,
};
const BUN = { types: ["bun", "node"], skipLibCheck: true, noEmit: true };

/**
 * The projects of the workspace, in the order they need each other: the packages of the app come first.
 *
 * @example
 * ```ts
 * const names = PROJECTS.map(({ name }) => name);
 * ```
 */
export const PROJECTS: readonly Project[] = [
  { name: "app-tests", include: ["shop/jobs/test"], options: BUN },
  { name: "misuse", include: ["type-tests/misuse"], options: BUN },
  { name: "schemas", include: ["type-tests/schemas"], options: BUN },
  { name: "messages", include: ["type-tests/messages"], options: BUN },
  {
    name: "entries",
    include: ["type-tests/entries/strict.ts"],
    options: STRICT_LIBRARIES,
  },
  { name: "ai", include: ["type-tests/entries/ai.ts"], options: BUN },
  { name: "speed", include: ["speed"], options: BUN },
];

const COPIED = /\.(?:tsx?|json)$/u;
const BUILT = /node_modules|dist/u;

const failed = (cause: unknown) =>
  CheckTypesError.make({ message: `The gates did not run: ${String(cause)}` });

/**
 * Runs a program and gives what it printed and how it ended.
 *
 * @example
 * ```ts
 * const { output } = yield* run("tsc", ["--version"], root);
 * ```
 */
export const run = Effect.fn("run")(
  function* (command: string, args: readonly string[], cwd: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(command, args, { cwd, extendEnv: true })
    );
    const output = yield* child.all.pipe(Stream.decodeText(), Stream.mkString);
    return { code: yield* child.exitCode, output };
  },
  Effect.scoped,
  Effect.mapError(failed)
);

/** Runs a program that must end well. */
const must = Effect.fnUntraced(function* (
  command: string,
  args: readonly string[],
  cwd: string
) {
  const { code, output } = yield* run(command, args, cwd);
  if (code !== 0) {
    return yield* CheckTypesError.make({
      message: `${command} ${args.join(" ")} failed in ${cwd}:\n${output}`,
    });
  }
  return output;
});

/** Builds and packs one package, and unpacks it where an app would have it. */
const install = Effect.fnUntraced(function* (
  packageDir: string,
  name: string,
  dir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const out = path.join(dir, "packed", name);
  const target = path.join(dir, "node_modules", "@strait", name);
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.makeDirectory(target, { recursive: true });
  yield* must("bunx", ["tsdown"], packageDir);
  yield* must("bun", ["pm", "pack", "--destination", out], packageDir);
  const tarball = (yield* fs.readDirectory(out)).find((file) =>
    file.endsWith(".tgz")
  );
  if (tarball === undefined) {
    return yield* CheckTypesError.make({
      message: `bun pm pack left no tarball for @strait/${name}`,
    });
  }
  yield* must(
    "tar",
    ["xzf", path.join(out, tarball), "-C", target, "--strip-components", "1"],
    dir
  );
});

/** Copies the TypeScript files of a directory, with their exact cases as code the compiler reads. */
const copySources = Effect.fnUntraced(function* (from: string, to: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = (yield* fs.readDirectory(from, { recursive: true })).filter(
    (name) => COPIED.test(name) && !BUILT.test(name)
  );
  yield* Effect.forEach(names, (name) =>
    Effect.gen(function* () {
      const text = yield* fs.readFileString(path.join(from, name));
      const target = path.join(to, name);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(
        target,
        name.endsWith(".json") ? text : parseCases(text).code
      );
    })
  );
});

/**
 * Makes the workspace: packs both packages, links what an app names, and copies the example app and the type tests.
 *
 * @example
 * ```ts
 * const dir = yield* makeWorkspace(root);
 * ```
 */
export const makeWorkspace = Effect.fn("makeWorkspace")(
  function* (root: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // The real path: the compiler prints it, and a temporary directory is often a link.
    const dir = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "strait-types-" })
    );
    const modules = path.join(dir, "node_modules");
    yield* fs.makeDirectory(path.join(modules, "@types"), { recursive: true });
    yield* fs.makeDirectory(path.join(modules, "@shop"), { recursive: true });
    for (const name of LINKED) {
      yield* fs.symlink(
        path.join(root, "node_modules", name),
        path.join(modules, name)
      );
    }
    yield* fs.symlink(
      path.join(dir, "shop", "jobs"),
      path.join(modules, "@shop", "jobs")
    );
    // One after the other: the React build reads the declarations of the first.
    yield* install(root, "ts", dir);
    yield* install(path.join(root, "packages", "react"), "react", dir);
    yield* copySources(
      path.join(root, "examples", "shop"),
      path.join(dir, "shop")
    );
    yield* copySources(
      path.join(root, "type-tests"),
      path.join(dir, "type-tests")
    );
    const write = (name: string, text: string) =>
      fs.writeFileString(path.join(dir, name), text);
    yield* write("package.json", yield* encodeJson({ type: "module" }));
    for (const place of ["", "shop/jobs/src/", "shop/web/src/"]) {
      yield* write(`${place}exact.d.ts`, EXACT_TYPES);
    }
    for (const { include, name, options } of PROJECTS) {
      yield* write(
        `tsconfig.${name}.json`,
        yield* encodeJson({
          compilerOptions: { ...STRICT, ...options },
          include: [...include, "exact.d.ts"],
        })
      );
    }
    return dir;
  },
  Effect.mapError((cause) =>
    cause._tag === "CheckTypesError" ? cause : failed(cause)
  )
);

/**
 * Compiles one project and gives its errors, with the files as paths from the workspace.
 *
 * @example
 * ```ts
 * const errors = yield* compile(dir, tsc, "tsconfig.misuse.json");
 * ```
 */
export const compile = Effect.fn("compile")(function* (
  dir: string,
  tsc: string,
  project: string,
  flags: readonly string[] = []
) {
  const { code, output } = yield* run(
    tsc,
    ["-p", project, "--pretty", "false", ...flags],
    dir
  );
  const diagnostics: readonly Diagnostic[] = readDiagnostics(
    output.replaceAll(`${dir}/`, "")
  );
  if (code !== 0 && diagnostics.length === 0) {
    return yield* CheckTypesError.make({
      message: `${tsc} -p ${project} ended with ${code} and no error it names:\n${output}`,
    });
  }
  return { diagnostics, output };
});
