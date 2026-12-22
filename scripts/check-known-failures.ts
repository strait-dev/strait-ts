/**
 * Keeps `test/known-failures.json` honest: the bugs that are known and not fixed yet.
 *
 *   bun run check:known
 *
 * Each open bug has a test made with `knownFailure()`, and each fixed one keeps an ordinary test with its id in the
 * title. Compared with `main`, no bug may be added to the open ones, and none may disappear: it moves to `fixed`.
 * That an open bug is still there is for the test itself to say; it is red once the bug is gone.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Schema } from "effect";
import { filesBelow, finish, readAtBase, readText } from "./gates";

const LIST = "test/known-failures.json";

const Bugs = Schema.Struct({
  $comment: Schema.optionalKey(Schema.String),
  open: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      where: Schema.String,
      what: Schema.String,
    })
  ),
  fixed: Schema.Array(Schema.String),
});

/**
 * The list of known bugs.
 *
 * @example
 * ```ts
 * const bugs: Bugs = { open: [{ id: "a", where: "src/a.ts", what: "It hangs" }], fixed: ["b"] };
 * ```
 */
export type Bugs = typeof Bugs.Type;

const decodeBugs = Schema.decodeUnknownEffect(Schema.fromJsonString(Bugs));

const KNOWN = /\bknownFailure\(\s*"(?<id>[^"]+)"/gu;
const ORDINARY = /\b(?:test|it)\(\s*["'`]\[(?<id>[^\]]+)\]/gu;

const idsIn = (texts: readonly string[], pattern: RegExp): readonly string[] =>
  texts.flatMap((text) =>
    [...text.matchAll(pattern)].map((match) => match.groups?.id ?? "")
  );

const looserThan = (before: Bugs, now: Bugs): readonly string[] => {
  const open = now.open.map((bug) => bug.id);
  const was = before.open.map((bug) => bug.id);
  return [
    ...open
      .filter((id) => !(was.includes(id) || before.fixed.includes(id)))
      .map((id) => `${id} is new: the list may only get shorter. Fix it`),
    ...open
      .filter((id) => before.fixed.includes(id))
      .map((id) => `${id} was fixed and is open again`),
    ...[...was, ...before.fixed]
      .filter((id) => !(open.includes(id) || now.fixed.includes(id)))
      .map((id) => `${id} is gone: move it to fixed and keep its test`),
  ];
};

/**
 * Every way the list disagrees with the tests, or loosens the list of `main`; empty when it does neither.
 *
 * @example
 * ```ts
 * const problems = knownFailureProblems(now, before, [testFileText]);
 * ```
 */
export const knownFailureProblems = (
  now: Bugs,
  before: Bugs | undefined,
  texts: readonly string[]
): readonly string[] => {
  const problems: string[] = [];
  const open = now.open.map((bug) => bug.id);
  const known = idsIn(texts, KNOWN);
  const ordinary = new Set(idsIn(texts, ORDINARY));
  const all = [...open, ...now.fixed];
  for (const id of new Set(all.filter((each, at) => all.indexOf(each) < at))) {
    problems.push(`${id} is in the list twice`);
  }
  for (const id of open) {
    if (!known.includes(id)) {
      problems.push(`${id} is open and has no knownFailure("${id}") test`);
    }
  }
  for (const id of known) {
    if (!open.includes(id)) {
      problems.push(`a test calls knownFailure("${id}"), which is not open`);
    }
  }
  for (const id of now.fixed) {
    if (!ordinary.has(id)) {
      problems.push(`${id} is fixed and has no test("[${id}] ...")`);
    }
  }
  return before === undefined
    ? problems
    : [...problems, ...looserThan(before, now)];
};

const isTest = (file: string): boolean =>
  file.endsWith(".test.ts") || file.endsWith(".test.tsx");

const main = Effect.gen(function* () {
  const now = yield* decodeBugs(yield* readText(LIST));
  const base = yield* readAtBase(LIST);
  const before = base === undefined ? undefined : yield* decodeBugs(base);
  const files = [
    ...(yield* filesBelow("test", isTest)),
    ...(yield* filesBelow("packages/react/test", isTest)),
    ...(yield* filesBelow("packages/create-strait/test", isTest)),
  ];
  const texts = yield* Effect.forEach(files, readText, { concurrency: 16 });
  yield* finish(
    `${LIST} is not right`,
    knownFailureProblems(now, before, texts),
    `${now.open.length} known bugs open, ${now.fixed.length} fixed; each has its test.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
