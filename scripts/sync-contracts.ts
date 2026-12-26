/**
 * Pins the server contracts in `contracts/` to one strait commit.
 *
 *   bun run sync:contracts --update <sha>   copy the files of strait <sha> into contracts/ and rewrite the pin
 *   bun run check:contracts                 verify contracts/ against the pin, and report drift from origin/master
 *
 * Files are read from a local strait checkout (`~/strait`, or `STRAIT_REPO`) with `git rev-parse`,
 * `git ls-tree` and `git show` only: the checkout is never changed. `--check` compares with
 * origin/master only when the checkout exists, so it also runs where there is none.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Array as Arr,
  Config,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Schema,
  String as Str,
  Stream,
} from "effect";
import { Digest } from "effect/crypto";
import { dual } from "effect/Function";
import { ChildProcess } from "effect/process";

/** The strait ref that `--check` compares the pin with. */
export const UPSTREAM_REF = "origin/master";

/** Name of the pin file inside the contracts folder. */
export const PIN_FILE = "pin.json";

/**
 * One rule that maps strait files into `contracts/`. A rule with `exact` names one file; a
 * rule with `prefix` takes every file under it, except those `exclude` matches.
 */
export type Source =
  | {
      readonly exact: string;
      readonly to: string;
      readonly optional: boolean;
    }
  | {
      readonly prefix: string;
      readonly to: string;
      readonly exclude: RegExp | undefined;
    };

/** What the SDK pins: the OpenAPI file, the proto, the protocol files and the vectors. */
export const SOURCES: readonly Source[] = [
  {
    exact: "apps/docs/api-reference/openapi.json",
    to: "openapi.json",
    optional: false,
  },
  {
    exact: "apps/strait/proto/worker/v1/worker.proto",
    to: "proto/worker/v1/worker.proto",
    optional: false,
  },
  // The server's Go tests beside the protocol files are not contracts.
  {
    prefix: "apps/strait/protocol/",
    to: "protocol/",
    exclude: /\.go$/u,
  },
  {
    prefix: "apps/strait/testdata/protocol/1.0/",
    to: "testdata/protocol/1.0/",
    exclude: undefined,
  },
  {
    exact: "apps/strait/testdata/signing-vectors.json",
    to: "testdata/signing-vectors.json",
    optional: false,
  },
  // The source of GET /schemas/v1/strait.json.
  {
    exact: "apps/strait/schemas/strait.json",
    to: "schemas/strait.json",
    optional: true,
  },
];

/** One pinned file: its path in `contracts/`, its path in strait, and its SHA-256. */
export const PinnedFile = Schema.Struct({
  path: Schema.String,
  upstream: Schema.String,
  sha256: Schema.String,
});

/** The pin: the strait commit the files come from, and every file with its hash. */
export const Pin = Schema.Struct({
  $comment: Schema.String,
  repository: Schema.String,
  commit: Schema.String,
  files: Schema.Array(PinnedFile),
});

/** The decoded pin. */
export type Pin = typeof Pin.Type;

const PinJson = Schema.fromJsonString(Pin, { space: 2 });

/** Why the sync failed. `code` is stable; `message` says the fix. */
export class SyncContractsError extends Schema.TaggedError<
  SyncContractsError,
  { readonly brand: unique symbol }
>()("SyncContractsError", {
  code: Schema.Literals([
    "contracts.usage",
    "contracts.git_failed",
    "contracts.source_missing",
    "contracts.pin_invalid",
    "contracts.pin_mismatch",
    "contracts.upstream_drift",
  ]),
  message: Schema.String,
}) {}

/** A file and its hash, in `contracts/` or upstream. */
export interface HashedFile {
  readonly path: string;
  readonly sha256: string;
}

/** A difference between the pin and the files found. */
export interface Difference {
  readonly kind: "changed" | "missing" | "unpinned";
  readonly path: string;
}

/** A strait file and where it goes in `contracts/`. */
export interface SelectedFile {
  readonly path: string;
  readonly upstream: string;
}

const byPath = Order.mapInput(
  Str.Order,
  (file: { readonly path: string }) => file.path
);

const selectFromSource = (
  source: Source,
  present: ReadonlySet<string>,
  upstreamFiles: readonly string[]
): Effect.Effect<readonly SelectedFile[], SyncContractsError> => {
  if ("exact" in source) {
    if (present.has(source.exact)) {
      return Effect.succeed([{ upstream: source.exact, path: source.to }]);
    }
    return source.optional
      ? Effect.succeed([])
      : Effect.fail(
          SyncContractsError.make({
            code: "contracts.source_missing",
            message: `${source.exact} is not in the strait tree. Pick a commit of strait that has it, or change SOURCES in scripts/sync-contracts.ts.`,
          })
        );
  }
  const { prefix, to, exclude } = source;
  const matching = Arr.filter(
    upstreamFiles,
    (file) => Str.startsWith(prefix)(file) && !(exclude?.test(file) ?? false)
  );
  return Effect.succeed(
    Arr.map(matching, (file) => ({
      upstream: file,
      path: to + Str.slice(prefix.length)(file),
    }))
  );
};

/**
 * Maps the file list of a strait tree to `contracts/` paths, sorted by path. Fails when a
 * required file is missing.
 */
export const selectFiles = Effect.fn("selectFiles")(function* (
  upstreamFiles: readonly string[]
) {
  const present = new Set(upstreamFiles);
  const groups = yield* Effect.forEach(
    SOURCES,
    (source) => selectFromSource(source, present, upstreamFiles),
    { concurrency: 1 }
  );
  return Arr.sort(Arr.flatten(groups), byPath);
});

/** Compares the pinned files with the files found, by path and hash. */
export const compareFiles: {
  (
    found: readonly HashedFile[]
  ): (pinned: readonly HashedFile[]) => readonly Difference[];
  (
    pinned: readonly HashedFile[],
    found: readonly HashedFile[]
  ): readonly Difference[];
} = dual(
  2,
  (
    pinned: readonly HashedFile[],
    found: readonly HashedFile[]
  ): readonly Difference[] => {
    const foundByPath = new Map(
      Arr.map(found, (file) => [file.path, file.sha256] as const)
    );
    const pinnedPaths = new Set(Arr.map(pinned, (file) => file.path));
    const missing = Arr.map(
      Arr.filter(pinned, (file) => !foundByPath.has(file.path)),
      (file): Difference => ({ path: file.path, kind: "missing" })
    );
    const changed = Arr.map(
      Arr.filter(pinned, (file) => {
        const hash = foundByPath.get(file.path);
        return hash !== undefined && hash !== file.sha256;
      }),
      (file): Difference => ({ path: file.path, kind: "changed" })
    );
    const unpinned = Arr.map(
      Arr.filter(found, (file) => !pinnedPaths.has(file.path)),
      (file): Difference => ({ path: file.path, kind: "unpinned" })
    );
    return Arr.sort([...missing, ...changed, ...unpinned], byPath);
  }
);

const describe = (
  differences: readonly Difference[],
  unpinned: string
): string =>
  Arr.join(
    Arr.map(
      differences,
      (d) => `  ${d.kind === "unpinned" ? unpinned : d.kind}: ${d.path}`
    ),
    "\n"
  );

const sha256 = Effect.fn("sha256")(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, bytes);
});

const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(
    Arr.reduce(chunks, 0, (n, part) => n + part.length)
  );
  Arr.reduce(chunks, 0, (offset, part) => {
    out.set(part, offset);
    return offset + part.length;
  });
  return out;
};

/** Runs `git -C <repo> <args>` and gives its stdout as bytes. */
export const git = Effect.fn("git")(function* (
  repo: string,
  args: readonly string[]
) {
  const handle = yield* ChildProcess.make("git", ["-C", repo, ...args], {
    stderr: "ignore",
  });
  const [stdout, exitCode] = yield* Effect.all(
    [Stream.runCollect(handle.stdout), handle.exitCode],
    { concurrency: 2 }
  );
  if (exitCode !== 0) {
    return yield* SyncContractsError.make({
      code: "contracts.git_failed",
      message: `git ${Arr.join(args, " ")} failed in ${repo} with exit code ${exitCode}. Check that ${repo} is a strait checkout and that the commit exists there.`,
    });
  }
  return concat(stdout);
}, Effect.scoped);

const gitText = (repo: string, args: readonly string[]) =>
  Effect.map(git(repo, args), (bytes) => new TextDecoder().decode(bytes));

/** Resolves a ref of the strait checkout to a full commit SHA. */
export const resolveCommit = Effect.fn("resolveCommit")(function* (
  repo: string,
  ref: string
) {
  const out = yield* gitText(repo, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return Str.trim(out);
});

/** Reads the contract files of one strait commit, with their bytes and hashes. */
export const readUpstream = Effect.fn("readUpstream")(function* (
  repo: string,
  commit: string
) {
  const tree = yield* gitText(repo, ["ls-tree", "-r", "--name-only", commit]);
  const names = Arr.filter(Str.split("\n")(tree), Str.isNonEmpty);
  const selected = yield* selectFiles(names);
  return yield* Effect.forEach(
    selected,
    (file) =>
      Effect.gen(function* () {
        const bytes = yield* git(repo, ["show", `${commit}:${file.upstream}`]);
        const hash = yield* sha256(bytes);
        return { ...file, bytes, sha256: hash };
      }),
    { concurrency: 8 }
  );
});

/** Reads and decodes `contracts/pin.json`. */
export const readPin = Effect.fn("readPin")(function* (contractsDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(contractsDir, PIN_FILE));
  return yield* Schema.decodeEffect(PinJson)(text).pipe(
    Effect.mapError((error) =>
      SyncContractsError.make({
        code: "contracts.pin_invalid",
        message: `contracts/${PIN_FILE} is not a valid pin: ${error.message}. Rewrite it with bun run sync:contracts --update <sha>.`,
      })
    )
  );
});

/** Lists every file under `contracts/` except the pin, with its hash. */
export const readLocal = Effect.fn("readLocal")(function* (
  contractsDir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(contractsDir, { recursive: true });
  const files = yield* Effect.filter(entries, (entry) =>
    Effect.map(
      fs.stat(path.join(contractsDir, entry)),
      (info) => info.type === "File" && entry !== PIN_FILE
    )
  );
  return yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const bytes = yield* fs.readFile(path.join(contractsDir, file));
        const hash = yield* sha256(bytes);
        return { path: Arr.join(Str.split(path.sep)(file), "/"), sha256: hash };
      }),
    { concurrency: 8 }
  );
});

/**
 * Copies the contract files of strait `ref` into `contractsDir`, removes the files that are no
 * longer contracts, and writes the pin.
 */
export const update = Effect.fn("update")(function* (
  repo: string,
  contractsDir: string,
  ref: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commit = yield* resolveCommit(repo, ref);
  const files = yield* readUpstream(repo, commit);
  yield* fs.remove(contractsDir, { recursive: true, force: true });
  yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const target = path.join(contractsDir, file.path);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFile(target, file.bytes);
      }),
    { concurrency: 8, discard: true }
  );
  const pin: Pin = {
    $comment:
      "Written by bun run sync:contracts --update <sha>. Never edit by hand; bun run check:contracts verifies it.",
    repository: "strait-dev/strait",
    commit,
    files: Arr.map(files, (file) => ({
      path: file.path,
      upstream: file.upstream,
      sha256: file.sha256,
    })),
  };
  const json = yield* Schema.encodeEffect(PinJson)(pin);
  yield* fs.writeFileString(path.join(contractsDir, PIN_FILE), `${json}\n`);
  return pin;
});

/** Fails when a file in `contractsDir` differs from the pin, is missing, or is not pinned. */
export const checkPin = Effect.fn("checkPin")(function* (contractsDir: string) {
  const pin = yield* readPin(contractsDir);
  const local = yield* readLocal(contractsDir);
  const differences = compareFiles(pin.files, local);
  if (Arr.isReadonlyArrayNonEmpty(differences)) {
    return yield* SyncContractsError.make({
      code: "contracts.pin_mismatch",
      message: `contracts/ does not match contracts/${PIN_FILE}:\n${describe(differences, "unpinned")}\nNever edit contracts/ by hand: run bun run sync:contracts --update ${pin.commit} to restore it, or --update <sha> to move the pin.`,
    });
  }
  return pin;
});

/**
 * Fails when the contract files at `ref` of the strait checkout differ from the pin. Gives the
 * commit `ref` points to.
 */
export const checkUpstream = Effect.fn("checkUpstream")(function* (
  repo: string,
  pin: Pin,
  ref: string
) {
  const commit = yield* resolveCommit(repo, ref);
  if (commit === pin.commit) {
    return commit;
  }
  const upstream = yield* readUpstream(repo, commit);
  const differences = compareFiles(pin.files, upstream);
  if (Arr.isReadonlyArrayNonEmpty(differences)) {
    return yield* SyncContractsError.make({
      code: "contracts.upstream_drift",
      message: `strait ${ref} (${commit}) has contracts that differ from the pin (${pin.commit}):\n${describe(differences, "new upstream")}\nRun bun run sync:contracts --update ${commit} and update the SDK to match.`,
    });
  }
  return commit;
});

const COMMIT_SHA = /^[0-9a-f]{7,40}$/u;

/** What the command line asks for. */
export type Command =
  | { readonly mode: "update"; readonly ref: string }
  | { readonly mode: "check" };

/** Parses the command line: `--update <sha>` or `--check`. */
export const parseArgs = (
  argv: readonly string[]
): Effect.Effect<Command, SyncContractsError> => {
  const [flag, value, ...rest] = argv;
  if (flag === "--check" && value === undefined) {
    return Effect.succeed({ mode: "check" });
  }
  if (
    flag === "--update" &&
    value !== undefined &&
    COMMIT_SHA.test(value) &&
    rest.length === 0
  ) {
    return Effect.succeed({ mode: "update", ref: value });
  }
  return Effect.fail(
    SyncContractsError.make({
      code: "contracts.usage",
      message:
        "Usage: bun run scripts/sync-contracts.ts --update <sha> | --check. --update takes a strait commit SHA in hex.",
    })
  );
};

const straitRepo = Effect.fn("straitRepo")(function* () {
  const path = yield* Path.Path;
  const fromEnv = yield* Config.option(Config.String("STRAIT_REPO"));
  if (Option.isSome(fromEnv)) {
    return fromEnv.value;
  }
  const home = yield* Config.String("HOME");
  return path.join(home, "strait");
});

const main = Effect.fn("main")(function* (argv: readonly string[]) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const command = yield* parseArgs(argv);
  const contractsDir = path.join(import.meta.dir, "..", "contracts");
  const repo = yield* straitRepo();
  if (command.mode === "update") {
    const pin = yield* update(repo, contractsDir, command.ref);
    yield* Console.log(
      `contracts/ pinned to strait ${pin.commit}: ${pin.files.length} files.`
    );
    return;
  }
  const pin = yield* checkPin(contractsDir);
  yield* Console.log(
    `contracts/ matches the pin: ${pin.files.length} files at strait ${pin.commit}.`
  );
  const hasCheckout = yield* fs.exists(path.join(repo, ".git"));
  if (!hasCheckout) {
    yield* Console.log(
      `No strait checkout at ${repo}: skipped the drift check against ${UPSTREAM_REF}.`
    );
    return;
  }
  const upstream = yield* checkUpstream(repo, pin, UPSTREAM_REF);
  yield* Console.log(
    upstream === pin.commit
      ? `strait ${UPSTREAM_REF} is the pinned commit.`
      : `strait ${UPSTREAM_REF} moved to ${upstream}; its contract files are the pinned ones.`
  );
});

/** Every service the script needs. */
export const layer = Layer.mergeAll(BunServices.layer, Digest.layerWebCrypto);

if (import.meta.main) {
  BunRuntime.runMain(
    main(process.argv.slice(2)).pipe(
      Effect.tapError((error) =>
        Console.error(
          error._tag === "SyncContractsError"
            ? `${error.code}: ${error.message}`
            : String(error)
        )
      ),
      Effect.provide(layer)
    ),
    { disableErrorReporting: true }
  );
}
