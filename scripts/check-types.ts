/**
 * The type gates of the SDK (T1 to T8 of the 0.8.0 plan) behind one command. It packs `@strait/ts` and
 * `@strait/react`, compiles the example app and the type tests against the packed files, and compares what does not
 * hold with `type-tests/known-failures.json`: a new failure fails the check, and so does a known one that is gone.
 *
 *   bun run check:types           # every gate
 *   bun run check:types --write   # also save the error texts of type-tests/messages
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import type { Diagnostic, Verdict } from "./types/cases";
import { judge, parseCases } from "./types/cases";
import { castFailures, declarationFailures } from "./types/files";
import type { Failure } from "./types/known";
import { checkKnown, KnownFailures } from "./types/known";
import { messageFailures } from "./types/messages";
import { checkSpeed, writeManyJobs } from "./types/speed";
import {
  CheckTypesError,
  compile,
  makeWorkspace,
  PROJECTS,
  run,
} from "./types/workspace";

const readKnown = Schema.decodeUnknownEffect(
  Schema.fromJsonString(KnownFailures)
);

const SHOP = /^shop\//u;

/** Where a file of the workspace is in the repository. */
const sourceOf = (file: string): string => file.replace(SHOP, "examples/shop/");

const failureOf = (verdict: Verdict): Failure => ({
  id: verdict.id,
  state: verdict.state,
  place: `${sourceOf(verdict.file)}:${verdict.line}`,
  detail: verdict.detail,
});

const CHUNK = /-[0-9a-f]{8}(?=\.d\.ts$)/u;
const SOURCE = /\.tsx?$/u;
const QUOTED = /'(?<name>[^']+)'/u;

/** T7: an error outside of a case, such as one in the declarations of the SDK, is a failure with an id of its own. */
const strayFailure = (stray: Diagnostic): Failure => {
  const file = sourceOf(stray.file)
    .replace("node_modules/", "")
    .replace(CHUNK, "");
  const name = QUOTED.exec(stray.message)?.groups?.name ?? `${stray.line}`;
  return {
    id: `strict.${file}.${stray.code}.${name}`,
    state: "does-not-compile",
    place: `${file}:${stray.line}`,
    detail: stray.message,
  };
};

/** Judges the cases of the files that a compiler run read, and gives the errors that belong to no case. */
const judgeFiles = Effect.fnUntraced(function* (
  root: string,
  files: readonly string[],
  diagnostics: readonly Diagnostic[]
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const verdicts: Verdict[] = [];
  const strays = diagnostics.filter((error) => !files.includes(error.file));
  for (const file of files) {
    const text = yield* fs.readFileString(path.join(root, sourceOf(file)));
    const result = judge(file, parseCases(text).cases, diagnostics);
    verdicts.push(...result.verdicts);
    strays.push(...result.strays);
  }
  return { verdicts, strays: strays.map(strayFailure) };
});

const sourcesIn = Effect.fnUntraced(function* (dir: string, folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (folder.endsWith(".ts")) {
    return [folder];
  }
  const names = yield* fs.readDirectory(path.join(dir, folder), {
    recursive: true,
  });
  return names
    .filter((name) => SOURCE.test(name) && !name.endsWith(".d.ts"))
    .map((name) => path.join(folder, name))
    .sort();
});

/** T7: both packages of the app with one compiler, `jobs` first: `web` reads the declarations it emits. */
const compileApp = Effect.fnUntraced(function* (dir: string, tsc: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.remove(path.join(dir, "shop/jobs/dist"), {
    recursive: true,
    force: true,
  });
  const jobs = yield* compile(dir, tsc, "shop/jobs");
  const web = yield* compile(dir, tsc, "shop/web");
  return [...jobs.diagnostics, ...web.diagnostics];
});

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const write = process.argv.includes("--write");
  const known = yield* readKnown(
    yield* fs.readFileString(path.join(root, "type-tests/known-failures.json"))
  );
  const newest = path.join(root, "node_modules/typescript/bin/tsc");
  const oldest = path.join(root, "node_modules/typescript-oldest/bin/tsc");

  const dir = yield* makeWorkspace(root);
  yield* writeManyJobs(dir);

  // T1, T7: the app on the newest TypeScript, with each exact type.
  const appFiles = [
    ...(yield* sourcesIn(dir, "shop/jobs/src")),
    ...(yield* sourcesIn(dir, "shop/web/src")),
  ];
  const app = yield* compileApp(dir, newest);
  const newestApp = yield* judgeFiles(root, appFiles, app);

  // T1, T2, T4: the rest reads the declarations the app emitted, so it can run at the same time.
  const groups = PROJECTS.filter(
    ({ name }) => name !== "speed" && name !== "messages"
  );
  const judged = yield* Effect.forEach(
    groups,
    ({ include, name }) =>
      Effect.gen(function* () {
        const { diagnostics } = yield* compile(
          dir,
          newest,
          `tsconfig.${name}.json`
        );
        const files = yield* sourcesIn(dir, include[0] ?? "");
        // The tests of the app read its sources again; those were judged above.
        return yield* judgeFiles(
          root,
          files,
          diagnostics.filter(({ file }) => !appFiles.includes(file))
        );
      }),
    { concurrency: 3 }
  );
  const all = [newestApp, ...judged];
  const verdicts = all.flatMap((one) => one.verdicts);

  const failures: Failure[] = [
    ...all.flatMap(({ strays }) => strays),
    ...verdicts.filter(({ state }) => state !== "holds").map(failureOf),
    ...(yield* messageFailures(root, dir, newest, write)),
    ...(yield* declarationFailures(root, dir)),
    ...(yield* castFailures(root)),
  ];

  // T1: the tests of the app pass on the packed files.
  const tests = yield* run("bun", ["test", "./shop/jobs/test"], dir);
  if (tests.code !== 0) {
    return yield* CheckTypesError.make({
      message: `The tests of the example app fail:\n${tests.output}`,
    });
  }

  // T7: the same app on the oldest TypeScript must see what the newest sees, no more and no less.
  const [oldApp, oldEntries] = yield* Effect.all(
    [compileApp(dir, oldest), compile(dir, oldest, "tsconfig.entries.json")],
    { concurrency: 2 }
  );
  const oldestApp = yield* judgeFiles(root, appFiles, [
    ...oldApp,
    ...oldEntries.diagnostics,
  ]);
  const idsOf = (results: readonly (typeof oldestApp)[]) =>
    results.flatMap(({ strays, verdicts: judgedCases }) => [
      ...judgedCases.map(({ id, state }) => `[${id}] ${state}`),
      ...strays.map(({ id }) => `[${id}]`),
    ]);
  const onOldest = idsOf([oldestApp]);
  const onNewest = idsOf([
    newestApp,
    ...judged.filter((_, index) => groups[index]?.name === "entries"),
  ]);
  const differs = new Set([
    ...onOldest.filter((id) => !onNewest.includes(id)),
    ...onNewest.filter((id) => !onOldest.includes(id)),
  ]);
  if (differs.size > 0) {
    return yield* CheckTypesError.make({
      message: `The oldest and the newest TypeScript do not agree on:\n${[...differs].join("\n")}`,
    });
  }

  // T8, alone, so nothing else takes the processor.
  const speed = yield* checkSpeed(dir, newest);
  if (speed.problem !== undefined) {
    failures.push({
      id: "speed.300-jobs",
      state: "slow",
      place: "scripts/types/speed.ts:1",
      detail: speed.problem,
    });
  }

  const holds = verdicts.filter(({ state }) => state === "holds").length;
  yield* Console.log(
    `${holds} of ${verdicts.length} type cases hold. ${speed.summary}`
  );
  const problems = checkKnown(known, failures);
  if (problems.length > 0) {
    return yield* CheckTypesError.make({
      message: `${problems.length} problems:\n${problems.join("\n")}`,
    });
  }
  yield* Console.log(
    `The type gates pass, with ${known.length} known failures in type-tests/known-failures.json.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(
    main.pipe(Effect.scoped, Effect.provide(BunServices.layer))
  );
}
