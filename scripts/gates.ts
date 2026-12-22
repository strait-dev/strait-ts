/**
 * What the gates of the tests share: `check-coverage.ts`, `check-exports-tested.ts`, `check-known-failures.ts` and
 * `mutants.ts`. A gate compares the repository with a list in `test/`, and that list with the one on `main`, so a
 * pull request cannot make a gate pass by loosening its list.
 *
 * @module
 */
import {
  Config,
  Console,
  Effect,
  FileSystem,
  Path,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Why a gate failed. Every code says what to fix.
 *
 * @example
 * ```ts
 * const error = GateError.make({ code: "gate.failed", message: "Two exports have no test." });
 * ```
 */
export class GateError extends Schema.TaggedError<
  GateError,
  { readonly brand: unique symbol }
>()("GateError", {
  code: Schema.Literals(["gate.unreadable", "gate.failed"]),
  message: Schema.String,
}) {}

const unreadable = (what: string) => (error: { readonly message: string }) =>
  GateError.make({
    code: "gate.unreadable",
    message: `${what} could not be read: ${error.message}`,
  });

/**
 * A file of the repository, as text.
 *
 * @example
 * ```ts
 * const text = yield* readText("test/known-failures.json");
 * ```
 */
export const readText = Effect.fn("readText")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.mapError(unreadable(file)));
});

/**
 * Every source file below `folder` whose path `keep` accepts, sorted, without installed packages.
 *
 * @example
 * ```ts
 * const tests = yield* filesBelow("test", (file) => file.endsWith(".test.ts"));
 * ```
 */
export const filesBelow = Effect.fn("filesBelow")(function* (
  folder: string,
  keep: (file: string) => boolean
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const names = yield* fs
    .readDirectory(folder, { recursive: true })
    .pipe(Effect.mapError(unreadable(folder)));
  return names
    .filter((name) => !name.includes("node_modules"))
    .map((name) => path.join(folder, name))
    .filter(keep)
    .toSorted();
});

/**
 * Runs a command in `cwd` and gives its exit code and all it wrote.
 *
 * @example
 * ```ts
 * const { code, output } = yield* run("bun", ["test"], "packages/react");
 * ```
 */
export const run = Effect.fn("run")(function* (
  command: string,
  args: readonly string[],
  cwd: string
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(command, args, { cwd, stdin: "ignore" })
  );
  const [output, code] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode],
    { concurrency: 2 }
  );
  return { code: Number(code), output };
}, Effect.scoped);

/** The commit a pull request is compared with. */
const baseRef = Config.String("GATE_BASE").pipe(
  Config.withDefault("origin/main")
);

/**
 * A file as it is on `main` (or at `GATE_BASE`); `undefined` when `main` does not have it. It fails when git does not
 * know the ref: a gate that cannot see `main` must not pass.
 *
 * @example
 * ```ts
 * const before = yield* readAtBase("test/known-failures.json");
 * ```
 */
export const readAtBase = Effect.fn("readAtBase")(function* (file: string) {
  const ref = yield* baseRef;
  const known = yield* run(
    "git",
    ["rev-parse", "--verify", `${ref}^{commit}`],
    "."
  );
  if (known.code !== 0) {
    return yield* GateError.make({
      code: "gate.unreadable",
      message: `git does not know ${ref}. Run git fetch origin main, or set GATE_BASE to the commit to compare with.`,
    });
  }
  const tree = yield* run("git", ["ls-tree", "--name-only", ref, file], ".");
  if (tree.output.trim() === "") {
    return;
  }
  const shown = yield* run("git", ["show", `${ref}:${file}`], ".");
  if (shown.code !== 0) {
    return yield* GateError.make({
      code: "gate.unreadable",
      message: `${file} could not be read at ${ref}: ${shown.output}`,
    });
  }
  return shown.output;
});

/**
 * Ends a gate: fails with every problem, or says what held.
 *
 * @example
 * ```ts
 * yield* finish("Exports without a test", problems, "Every export has a test.");
 * ```
 */
export const finish = Effect.fn("finish")(function* (
  title: string,
  problems: readonly string[],
  passed: string
) {
  if (problems.length > 0) {
    return yield* GateError.make({
      code: "gate.failed",
      message: `${title}:\n${problems.map((each) => `- ${each}`).join("\n")}`,
    });
  }
  yield* Console.log(passed);
});
