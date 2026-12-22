/**
 * Plants known faults in the SDK, one at a time, and fails when the tests stay green.
 *
 *   bun run mutants                    (or: bun run mutants client, for one area)
 *
 * The faults are in `test/gates/faults.ts`. Each is planted in a copy of the repository in a temporary folder, never
 * in this checkout, and the tests of its area run there. A fault no test catches is either listed with its reason or
 * a missing test. A listed one that is caught must leave the list. This is no part of `bun test`: it runs the tests
 * once for each fault.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Path, Queue } from "effect";
import type { Area, Fault } from "../test/gates/faults";
import { AREAS } from "../test/gates/faults";
import { finish, GateError, readText, run } from "./gates";

/** How many copies work at the same time. */
const COPIES = 3;
/** Tests that take longer than this hang because of the fault, so they noticed it. */
const PATIENCE = "90 seconds";

/** What the tests of the areas read. The rest of the repository is left out of the copies. */
const COPIED = [
  "src",
  "test",
  "scripts",
  "contracts",
  "schemas",
  "docs",
  "examples",
  "packages",
  "package.json",
  "tsconfig.json",
  "bunfig.toml",
  "compatibility.json",
] as const;

/**
 * The text of a file with a fault in it; `undefined` when the code to change is not there exactly once.
 *
 * @example
 * ```ts
 * const broken = plant("return a < b;", { file: "a.ts", what: "less", find: "<", replace: ">" });
 * ```
 */
export const plant = (text: string, fault: Fault): string | undefined => {
  const at = text.indexOf(fault.find);
  return at < 0 || text.includes(fault.find, at + 1)
    ? undefined
    : `${text.slice(0, at)}${fault.replace}${text.slice(at + fault.find.length)}`;
};

const makeCopy = Effect.fn("makeCopy")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const copy = yield* fs.makeTempDirectoryScoped({ prefix: "strait-mutants-" });
  yield* Effect.forEach(
    COPIED,
    (name) =>
      Effect.gen(function* () {
        const from = path.join(root, name);
        if (yield* fs.exists(from)) {
          yield* fs.copy(from, path.join(copy, name));
        }
      }),
    { discard: true }
  );
  yield* fs.symlink(
    path.join(root, "node_modules"),
    path.join(copy, "node_modules")
  );
  return copy;
});

/** Whether the tests are red in this copy. */
const isRed = (copy: string, tests: readonly string[]) =>
  run("bun", ["test", "--bail", ...tests], copy).pipe(
    Effect.map(({ code }) => code !== 0),
    Effect.timeoutOrElse({
      duration: PATIENCE,
      orElse: () => Effect.succeed(true),
    })
  );

const problemOf = Effect.fn("problemOf")(function* (
  copy: string,
  area: Area,
  fault: Fault
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(copy, fault.file);
  const text = yield* readText(file);
  const broken = plant(text, fault);
  const name = `${fault.file}: ${fault.what}`;
  if (broken === undefined) {
    return `${name}: its code is not in the file exactly once. Update the fault`;
  }
  yield* fs.writeFileString(file, broken);
  const red = yield* isRed(copy, area.tests).pipe(
    Effect.ensuring(Effect.ignore(fs.writeFileString(file, text)))
  );
  yield* Console.log(`${red ? "caught  " : "SURVIVED"} ${name}`);
  if (red) {
    return fault.survives === undefined
      ? undefined
      : `${name}: a test catches it now. Take off its survives`;
  }
  return fault.survives === undefined
    ? `${name}: no test catches it`
    : undefined;
});

const main = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const wanted = process.argv.slice(2);
  const areas = AREAS.filter(
    (area) =>
      wanted.length === 0 || wanted.some((word) => area.name.includes(word))
  );
  const copies = yield* Queue.unbounded<string>();
  yield* Effect.forEach(
    Array.from({ length: COPIES }),
    () =>
      makeCopy(root).pipe(Effect.flatMap((copy) => Queue.offer(copies, copy))),
    { concurrency: COPIES, discard: true }
  );
  const withCopy = <A, E, R>(use: (copy: string) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(Queue.take(copies), use, (copy) =>
      Queue.offer(copies, copy)
    );
  yield* Effect.forEach(
    areas,
    (area) =>
      withCopy((copy) => isRed(copy, area.tests)).pipe(
        Effect.filterOrFail(
          (red) => !red,
          () =>
            GateError.make({
              code: "gate.failed",
              message: `The tests of the ${area.name} fail without a fault: run bun test ${area.tests.join(" ")}`,
            })
        )
      ),
    { concurrency: COPIES, discard: true }
  );
  const problems = yield* Effect.forEach(
    areas.flatMap((area) => area.faults.map((fault) => ({ area, fault }))),
    ({ area, fault }) => withCopy((copy) => problemOf(copy, area, fault)),
    { concurrency: COPIES }
  );
  yield* finish(
    "The tests do not hold",
    problems.filter((problem) => problem !== undefined),
    `Every fault was caught, or is listed with the reason it is not (${problems.length} planted).`
  );
}).pipe(Effect.scoped);

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
