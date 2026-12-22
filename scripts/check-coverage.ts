/**
 * Fails when the tests cover too little of the code people wrote.
 *
 *   bun run check:coverage            (--write updates the held numbers)
 *
 * In every package the tests must reach 95% of the lines and 95% of the functions, and no file may be below 80% of
 * either. Generated code (`_generated`) does not count. A file with code that no test loads counts as 0%: Bun leaves
 * it out of its report, so it would otherwise hide.
 *
 * A package or file that does not reach that yet is in `test/gates/coverage.json` with the numbers it has. Those may
 * only go up, and the list may only get shorter; both are compared with `main`.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Transpiler } from "bun";
import { Console, Effect, FileSystem, Schema } from "effect";
import { parseAst } from "rolldown/parseAst";
import {
  filesBelow,
  finish,
  GateError,
  readAtBase,
  readText,
  run,
} from "./gates";

const HELD = "test/gates/coverage.json";
const PACKAGES = [".", "packages/react", "packages/create-strait"] as const;

const PACKAGE_TARGET = 95;
const FILE_TARGET = 80;
/** Two runs of the same tests differ by a few lines (a retry that did or did not happen). */
const TOLERANCE = 0.2;

const Share = Schema.Struct({
  lines: Schema.Number,
  functions: Schema.Number,
});

/**
 * How much of something the tests reach, in percent.
 *
 * @example
 * ```ts
 * const share: Share = { lines: 96.2, functions: 95.8 };
 * ```
 */
export type Share = typeof Share.Type;

const Held = Schema.Struct({
  $comment: Schema.optionalKey(Schema.String),
  held: Schema.Record(Schema.String, Share),
});
const HeldJson = Schema.fromJsonString(Held, { space: 2 });
const decodeHeld = Schema.decodeUnknownEffect(HeldJson);
const encodeHeld = Schema.encodeEffect(HeldJson);

/**
 * The shares by path: a package folder (`packages/react`) or a source file (`src/job/run.ts`).
 *
 * @example
 * ```ts
 * const shares: Shares = { "packages/create-strait": { lines: 46, functions: 50 } };
 * ```
 */
export type Shares = Readonly<Record<string, Share>>;

const count = (record: string, key: string): number =>
  Number(new RegExp(`^${key}:(\\d+)$`, "mu").exec(record)?.[1] ?? 0);

const percent = (hit: number, found: number): number =>
  found === 0 ? 100 : Math.floor((10_000 * hit) / found) / 100;

const SOURCE = /^SF:(?<file>.+)$/mu;

/**
 * The share of a package and of each of its source files, from the lcov report of its tests.
 *
 * @example
 * ```ts
 * const shares = sharesOf("packages/react", lcov);
 * ```
 */
export const sharesOf = (folder: string, lcov: string): Shares => {
  const prefix = folder === "." ? "" : `${folder}/`;
  const shares: Record<string, Share> = {};
  const total = { lines: 0, linesHit: 0, functions: 0, functionsHit: 0 };
  for (const record of lcov.split("end_of_record")) {
    const file = SOURCE.exec(record)?.groups?.file ?? "";
    if (file.startsWith("src/") && !file.includes("_generated")) {
      const [lines, linesHit] = [count(record, "LF"), count(record, "LH")];
      const [functions, functionsHit] = [
        count(record, "FNF"),
        count(record, "FNH"),
      ];
      shares[`${prefix}${file}`] = {
        lines: percent(linesHit, lines),
        functions: percent(functionsHit, functions),
      };
      total.lines += lines;
      total.linesHit += linesHit;
      total.functions += functions;
      total.functionsHit += functionsHit;
    }
  }
  shares[folder] = {
    lines: percent(total.linesHit, total.lines),
    functions: percent(total.functionsHit, total.functions),
  };
  return shares;
};

const targetOf = (path: string): number =>
  PACKAGES.some((folder) => folder === path) ? PACKAGE_TARGET : FILE_TARGET;

const reaches = (share: Share, target: number): boolean =>
  share.lines >= target && share.functions >= target;

const show = (share: Share): string =>
  `${share.lines}% of lines and ${share.functions}% of functions`;

/**
 * What does not reach its target, with its numbers: the list a `--write` holds.
 *
 * @example
 * ```ts
 * const held = belowTarget(shares);
 * ```
 */
export const belowTarget = (shares: Shares): Shares =>
  Object.fromEntries(
    Object.entries(shares)
      .filter(([path, share]) => !reaches(share, targetOf(path)))
      .toSorted(([a], [b]) => a.localeCompare(b))
  );

const shareProblem = (
  path: string,
  share: Share,
  floor: Share | undefined
): string | undefined => {
  const target = targetOf(path);
  if (reaches(share, target)) {
    return floor === undefined
      ? undefined
      : `${path} reaches ${target}% now: take it off the list with --write`;
  }
  if (floor === undefined) {
    return `${path} has ${show(share)}; it needs ${target}%`;
  }
  return share.lines < floor.lines - TOLERANCE ||
    share.functions < floor.functions - TOLERANCE
    ? `${path} has ${show(share)}; it had ${show(floor)}`
    : undefined;
};

const looserThan = (
  before: Shares,
  path: string,
  floor: Share
): string | undefined => {
  const was = before[path];
  if (was === undefined) {
    return `${path} is new on the list: it needs tests instead`;
  }
  return floor.lines < was.lines || floor.functions < was.functions
    ? `${path} is held at ${show(floor)}; main holds ${show(was)}`
    : undefined;
};

/**
 * Every share below its target or below its held numbers, and every way `held` is looser than `before`.
 *
 * @example
 * ```ts
 * const problems = coverageProblems(shares, held, heldOnMain);
 * ```
 */
export const coverageProblems = (
  shares: Shares,
  held: Shares,
  before: Shares | undefined
): readonly string[] =>
  [
    ...Object.entries(shares).map(([path, share]) =>
      shareProblem(path, share, held[path])
    ),
    ...Object.keys(held)
      .filter((path) => shares[path] === undefined)
      .map((path) => `${path} is on the list and does not exist`),
    ...Object.entries(held).map(([path, floor]) =>
      before === undefined ? undefined : looserThan(before, path, floor)
    ),
  ].filter((problem) => problem !== undefined);

const transpiler = new Transpiler({ loader: "tsx" });

/** Whether a source file does anything when it runs: not only types and re-exports. */
const hasCode = (source: string): boolean =>
  parseAst(transpiler.transformSync(source)).body.some(
    (node) =>
      node.type !== "ImportDeclaration" &&
      node.type !== "ExportAllDeclaration" &&
      !(node.type === "ExportNamedDeclaration" && node.declaration === null)
  );

const measure = Effect.fn("measure")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const report = yield* fs.makeTempDirectoryScoped({ prefix: "coverage-" });
  const { code, output } = yield* run(
    "bun",
    [
      "test",
      "--coverage",
      "--coverage-reporter=lcov",
      `--coverage-dir=${report}`,
    ],
    folder
  );
  if (code !== 0) {
    yield* Console.error(output);
    return yield* GateError.make({
      code: "gate.failed",
      message: `The tests of ${folder} fail, so their coverage means nothing. Their output is above.`,
    });
  }
  const shares = sharesOf(folder, yield* readText(`${report}/lcov.info`));
  const sources = yield* filesBelow(
    `${folder}/src`,
    (file) =>
      (file.endsWith(".ts") || file.endsWith(".tsx")) &&
      !file.endsWith(".d.ts") &&
      !file.includes("_generated")
  );
  const unseen: Record<string, Share> = {};
  for (const file of sources) {
    if (shares[file] === undefined && hasCode(yield* readText(file))) {
      unseen[file] = { lines: 0, functions: 0 };
    }
  }
  return { ...shares, ...unseen } satisfies Shares;
}, Effect.scoped);

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const measured = yield* Effect.forEach(PACKAGES, measure, {
    concurrency: PACKAGES.length,
  });
  const shares: Shares = Object.assign({}, ...measured);
  for (const folder of PACKAGES) {
    const share = shares[folder];
    if (share !== undefined) {
      yield* Console.log(`${folder}: ${show(share)}`);
    }
  }
  const file = yield* decodeHeld(yield* readText(HELD));
  const base = yield* readAtBase(HELD);
  const before = base === undefined ? undefined : yield* decodeHeld(base);
  let { held } = file;
  if (process.argv.includes("--write")) {
    held = belowTarget(shares);
    yield* fs.writeFileString(
      HELD,
      yield* encodeHeld({ ...file, held }).pipe(
        Effect.map((json) => `${json}\n`)
      )
    );
  }
  yield* finish(
    "Coverage is too low",
    coverageProblems(shares, held, before?.held),
    `Coverage holds: ${Object.keys(held).length} below the target and not lower than they were.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
