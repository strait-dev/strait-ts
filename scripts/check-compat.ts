/**
 * Fails when the compatibility table (`compatibility.json`) says something the code and the contracts do not.
 *
 *   bun run check:compat
 *
 * The newest row is the release this commit builds. It must speak the protocol versions the code speaks
 * (`PROTOCOL_VERSION` of the worker, `WORKFLOW_PROTOCOL` of `serve()`), name the strait commit `contracts/pin.json`
 * pins (the golden files the tests ran against), have test data for both protocols in `contracts/`, list test files
 * that exist, and be no older than `package.json`. Older rows must be older releases. `docs/compatibility.md` must
 * hold the table as this script renders it; `--write` writes it.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { WORKFLOW_PROTOCOL } from "../src/serve/protocol-version";
import { PROTOCOL_VERSION } from "../src/worker/protocol";

/**
 * Why the check failed. Every code says what to fix.
 *
 * @example
 * ```ts
 * const error = CheckCompatError.make({ code: "compat.mismatch", message: "Add a row for the new protocol." });
 * ```
 */
export class CheckCompatError extends Schema.TaggedError<
  CheckCompatError,
  { readonly brand: unique symbol }
>()("CheckCompatError", {
  code: Schema.Literals(["compat.unreadable", "compat.mismatch"]),
  message: Schema.String,
}) {}

const Release = Schema.Struct({
  sdk_version: Schema.String,
  worker_protocol: Schema.String,
  workflow_protocol: Schema.String,
  contracts_commit: Schema.String,
  tests: Schema.Array(Schema.String),
});

/**
 * One row of the table: a release of the SDK, the protocol versions it speaks and what it was tested with.
 *
 * @example
 * ```ts
 * const row: Release = { sdk_version: "0.7.0", worker_protocol: "1.0", workflow_protocol: "1.0", contracts_commit: "5924...", tests: [] };
 * ```
 */
export type Release = typeof Release.Type;

const Table = Schema.Struct({
  $comment: Schema.optionalKey(Schema.String),
  sdk: Schema.String,
  releases: Schema.NonEmptyArray(Release),
});

const decodeTable = Schema.decodeUnknownEffect(Schema.fromJsonString(Table));
const decodePin = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ commit: Schema.String }))
);
const decodeVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String }))
);

const SEMVER = /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$/u;

/** Compares two `x.y.z` versions; a version that is not one sorts first. */
const compareVersions = (a: string, b: string): number => {
  const parts = (version: string) =>
    [
      SEMVER.exec(version)?.groups?.major,
      SEMVER.exec(version)?.groups?.minor,
      SEMVER.exec(version)?.groups?.patch,
    ].map((part) => (part === undefined ? -1 : Number(part)));
  const [left, right] = [parts(a), parts(b)];
  for (const [index, value] of left.entries()) {
    const other = right[index] ?? -1;
    if (value !== other) {
      return value < other ? -1 : 1;
    }
  }
  return 0;
};

const MARK_START = "<!-- compatibility:start -->";
const MARK_END = "<!-- compatibility:end -->";

/**
 * The table of `docs/compatibility.md`, between its two markers.
 *
 * @example
 * ```ts
 * const markdown = renderTable(releases);
 * ```
 */
export const renderTable = (releases: readonly Release[]): string =>
  [
    MARK_START,
    "| @strait/ts | Worker protocol | Workflow protocol | Server contracts (strait commit) |",
    "|---|---|---|---|",
    ...[...releases]
      .reverse()
      .map(
        (row) =>
          `| ${row.sdk_version} | ${row.worker_protocol} | ${row.workflow_protocol} | \`${row.contracts_commit.slice(0, 12)}\` |`
      ),
    MARK_END,
  ].join("\n");

/**
 * Every way the table disagrees with the repository at `root`; empty when it agrees.
 *
 * @example
 * ```ts
 * const problems = yield* checkCompatibility(root);
 * ```
 */
export const checkCompatibility = Effect.fn("checkCompatibility")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const read = (file: string) =>
    fs.readFileString(path.join(root, file)).pipe(
      Effect.mapError((error) =>
        CheckCompatError.make({
          code: "compat.unreadable",
          message: `${file} could not be read: ${error.message}`,
        })
      )
    );
  const unreadable = (file: string) => (error: { readonly message: string }) =>
    CheckCompatError.make({
      code: "compat.unreadable",
      message: `${file} is not what this script reads: ${error.message}`,
    });
  const table = yield* decodeTable(yield* read("compatibility.json")).pipe(
    Effect.mapError(unreadable("compatibility.json"))
  );
  const pin = yield* decodePin(yield* read("contracts/pin.json")).pipe(
    Effect.mapError(unreadable("contracts/pin.json"))
  );
  const pkg = yield* decodeVersion(yield* read("package.json")).pipe(
    Effect.mapError(unreadable("package.json"))
  );
  const docs = yield* read("docs/compatibility.md");

  const problems: string[] = [];
  const newest = table.releases.at(-1) ?? table.releases[0];
  if (table.sdk !== "@strait/ts") {
    problems.push(`sdk is "${table.sdk}"; it must be "@strait/ts"`);
  }
  if (newest.worker_protocol !== PROTOCOL_VERSION) {
    problems.push(
      `the newest row speaks worker protocol ${newest.worker_protocol}, the worker speaks ${PROTOCOL_VERSION}: add a row for the new version`
    );
  }
  if (newest.workflow_protocol !== WORKFLOW_PROTOCOL) {
    problems.push(
      `the newest row speaks workflow protocol ${newest.workflow_protocol}, serve() speaks ${WORKFLOW_PROTOCOL}: add a row for the new version`
    );
  }
  if (newest.contracts_commit !== pin.commit) {
    problems.push(
      `the newest row was tested against strait ${newest.contracts_commit}, contracts/pin.json pins ${pin.commit}: add a row for the new pin`
    );
  }
  if (compareVersions(newest.sdk_version, pkg.version) < 0) {
    problems.push(
      `the newest row is ${newest.sdk_version}, older than package.json ${pkg.version}: the table lists a release that is not this one`
    );
  }
  for (const [index, row] of table.releases.entries()) {
    if (!SEMVER.test(row.sdk_version)) {
      problems.push(`${row.sdk_version} is not an x.y.z version`);
    }
    const next = table.releases[index + 1];
    if (
      next !== undefined &&
      compareVersions(row.sdk_version, next.sdk_version) >= 0
    ) {
      problems.push(
        `${row.sdk_version} comes before ${next.sdk_version}: list the rows oldest first, one per release`
      );
    }
  }
  const workerData = path.join(
    root,
    "contracts/testdata/protocol",
    newest.worker_protocol
  );
  if (!(yield* fs.exists(workerData).pipe(Effect.orElseSucceed(() => false)))) {
    problems.push(
      `contracts/ has no worker protocol test data for ${newest.worker_protocol} (${workerData})`
    );
  }
  const major = newest.workflow_protocol.split(".")[0] ?? "";
  const vectors = yield* fs
    .readFileString(
      path.join(
        root,
        `contracts/protocol/workflow/v${major}/testdata/vectors/messages.json`
      )
    )
    .pipe(Effect.orElseSucceed(() => ""));
  if (!vectors.includes(`"protocol": "${newest.workflow_protocol}"`)) {
    problems.push(
      `contracts/ has no workflow protocol test vectors for ${newest.workflow_protocol}`
    );
  }
  if (newest.tests.length === 0) {
    problems.push("the newest row names no test file");
  }
  for (const test of newest.tests) {
    if (
      !(yield* fs
        .exists(path.join(root, test))
        .pipe(Effect.orElseSucceed(() => false)))
    ) {
      problems.push(`the test file ${test} does not exist`);
    }
  }
  const rendered = renderTable(table.releases);
  if (!docs.includes(rendered)) {
    problems.push(
      "docs/compatibility.md does not hold the table of compatibility.json: run bun run check:compat --write"
    );
  }
  return problems as readonly string[];
});

/**
 * Writes the table of `compatibility.json` into `docs/compatibility.md`, between its markers.
 *
 * @example
 * ```ts
 * yield* writeDocsTable(root);
 * ```
 */
export const writeDocsTable = Effect.fn("writeDocsTable")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(root, "docs/compatibility.md");
  const table = yield* decodeTable(
    yield* fs.readFileString(path.join(root, "compatibility.json"))
  );
  const docs = yield* fs.readFileString(file);
  const start = docs.indexOf(MARK_START);
  const end = docs.indexOf(MARK_END);
  if (start < 0 || end < start) {
    return yield* CheckCompatError.make({
      code: "compat.unreadable",
      message: `docs/compatibility.md has no ${MARK_START} and ${MARK_END} markers. Add them where the table goes.`,
    });
  }
  yield* fs.writeFileString(
    file,
    `${docs.slice(0, start)}${renderTable(table.releases)}${docs.slice(end + MARK_END.length)}`
  );
});

const main = Effect.gen(function* () {
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  if (process.argv.includes("--write")) {
    yield* writeDocsTable(root);
  }
  const problems = yield* checkCompatibility(root);
  if (problems.length > 0) {
    return yield* CheckCompatError.make({
      code: "compat.mismatch",
      message: `compatibility.json disagrees with the repository. Fix each:\n${problems.join("\n")}`,
    });
  }
  yield* Console.log(
    "compatibility.json matches the code, the contracts pin and docs/compatibility.md."
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
