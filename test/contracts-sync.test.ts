import { describe, expect, test } from "bun:test";
import type { Layer, Scope } from "effect";
import { Array as Arr, Effect, FileSystem, Path } from "effect";
import { Digest } from "effect/crypto";
import {
  checkPin,
  checkUpstream,
  git,
  layer,
  parseArgs,
  readPin,
  selectFiles,
  update,
} from "../scripts/sync-contracts";

const contractsDir = new URL("../contracts", import.meta.url).pathname;

type Services = Layer.Success<typeof layer> | Scope.Scope;

const FULL_SHA = /^[0-9a-f]{40}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;

const run = <A, E>(effect: Effect.Effect<A, E, Services>) =>
  Effect.runPromise(Effect.provide(Effect.scoped(effect), layer));

const runFailure = <A, E>(effect: Effect.Effect<A, E, Services>) =>
  run(Effect.flip(effect));

/** The files a fake strait tree holds, by upstream path. */
const UPSTREAM_FILES: Record<string, string> = {
  "apps/docs/api-reference/openapi.json": '{"openapi":"3.1.0"}\n',
  "apps/strait/proto/worker/v1/worker.proto": 'syntax = "proto3";\n',
  "apps/strait/protocol/shapes.json": "{}\n",
  "apps/strait/protocol/workflow/v1/errors.json": "[]\n",
  "apps/strait/protocol/workflow/v1/vectors_test.go": "package v1\n",
  "apps/strait/protocol/workflow/v1/testdata/vectors/step-keys.json":
    '{"cases":[]}\n',
  "apps/strait/testdata/protocol/1.0/worker/01.json": "{}\n",
  "apps/strait/testdata/signing-vectors.json": '{"vectors":[]}\n',
  "apps/strait/internal/server.go": "package server\n",
};

const writeFiles = (root: string, files: Record<string, string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* Effect.forEach(
      Object.entries(files),
      ([name, contents]) =>
        Effect.gen(function* () {
          const target = path.join(root, name);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          yield* fs.writeFileString(target, contents);
        }),
      { concurrency: 1, discard: true }
    );
  });

const commitAll = (repo: string, message: string) =>
  Effect.gen(function* () {
    yield* git(repo, ["add", "-A"]);
    yield* git(repo, [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      message,
    ]);
    const head = yield* git(repo, ["rev-parse", "HEAD"]);
    const commit = new TextDecoder().decode(head).trim();
    yield* git(repo, ["update-ref", "refs/remotes/origin/master", commit]);
    return commit;
  });

/** A strait checkout in a temp folder, with origin/master at its first commit. */
const fakeStrait = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const repo = yield* fs.makeTempDirectoryScoped({ prefix: "fake-strait-" });
  yield* git(repo, ["init", "-q"]);
  yield* writeFiles(repo, UPSTREAM_FILES);
  const commit = yield* commitAll(repo, "first");
  return { repo, commit };
});

const sha256Hex = (text: string) =>
  Effect.gen(function* () {
    const digest = yield* Digest.Digest;
    return yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(text)
    );
  });

describe("contracts pin", () => {
  test("SDK-159: the SDK pins the proto, the workflow protocol files and the vectors to a strait commit", async () => {
    const pin = await run(checkPin(contractsDir));
    const paths = Arr.map(pin.files, (file) => file.path);

    expect(pin.repository).toBe("strait-dev/strait");
    expect(pin.commit).toMatch(FULL_SHA);
    expect(paths).toContain("openapi.json");
    expect(paths).toContain("proto/worker/v1/worker.proto");
    expect(paths).toContain("protocol/workflow/v1/errors.json");
    expect(paths).toContain("protocol/workflow/v1/limits.json");
    expect(paths).toContain("testdata/signing-vectors.json");
    expect(paths).toContain("schemas/strait.json");
    for (const vector of [
      "step-keys",
      "replay",
      "flows",
      "messages",
      "signatures",
    ]) {
      expect(paths).toContain(
        `protocol/workflow/v1/testdata/vectors/${vector}.json`
      );
    }
    expect(
      paths.some((p) => p.startsWith("protocol/workflow/v1/schemas/"))
    ).toBe(true);
    expect(
      paths.some((p) => p.startsWith("testdata/protocol/1.0/worker/"))
    ).toBe(true);
    expect(
      paths.some((p) => p.startsWith("testdata/protocol/1.0/server/"))
    ).toBe(true);
    expect(paths.some((p) => p.endsWith(".go"))).toBe(false);
    for (const file of pin.files) {
      expect(file.sha256).toMatch(SHA256_HEX);
    }
  });

  test("SDK-159: the drift check fails when a pinned file changes, goes missing or is not pinned", async () => {
    const error = await runFailure(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const copy = yield* fs.makeTempDirectoryScoped({
          prefix: "contracts-",
        });
        yield* fs.copy(contractsDir, copy, { overwrite: true });
        yield* fs.writeFileString(
          path.join(copy, "testdata/signing-vectors.json"),
          '{"vectors":"edited"}\n'
        );
        yield* fs.remove(path.join(copy, "proto/worker/v1/worker.proto"));
        yield* fs.writeFileString(path.join(copy, "extra.json"), "{}\n");
        return yield* checkPin(copy);
      })
    );

    expect(error._tag).toBe("SyncContractsError");
    if (error._tag !== "SyncContractsError") {
      return;
    }
    expect(error.code).toBe("contracts.pin_mismatch");
    expect(error.message).toContain("changed: testdata/signing-vectors.json");
    expect(error.message).toContain("missing: proto/worker/v1/worker.proto");
    expect(error.message).toContain("unpinned: extra.json");
    expect(error.message).toContain("bun run sync:contracts --update");
  });

  test("SDK-159: --update copies a strait commit and writes the SHA-256 of each file", async () => {
    const result = await run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const strait = yield* fakeStrait;
        const out = yield* fs.makeTempDirectoryScoped({ prefix: "contracts-" });
        const dir = path.join(out, "contracts");
        yield* fs.makeDirectory(dir);
        yield* fs.writeFileString(path.join(dir, "stale.json"), "{}\n");
        const pin = yield* update(strait.repo, dir, strait.commit);
        const reread = yield* readPin(dir);
        const checked = yield* checkPin(dir);
        const vector = yield* fs.readFileString(
          path.join(dir, "protocol/workflow/v1/testdata/vectors/step-keys.json")
        );
        const staleExists = yield* fs.exists(path.join(dir, "stale.json"));
        const expectedHash = yield* sha256Hex('{"vectors":[]}\n');
        return {
          strait,
          pin,
          reread,
          checked,
          vector,
          staleExists,
          expectedHash,
        };
      })
    );

    expect(result.pin.commit).toBe(result.strait.commit);
    expect(result.reread).toEqual(result.pin);
    expect(result.checked.commit).toBe(result.strait.commit);
    expect(result.vector).toBe('{"cases":[]}\n');
    expect(result.staleExists).toBe(false);
    expect(Arr.map(result.pin.files, (file) => file.path)).toEqual([
      "openapi.json",
      "proto/worker/v1/worker.proto",
      "protocol/shapes.json",
      "protocol/workflow/v1/errors.json",
      "protocol/workflow/v1/testdata/vectors/step-keys.json",
      "testdata/protocol/1.0/worker/01.json",
      "testdata/signing-vectors.json",
    ]);
    expect(
      result.pin.files.find(
        (file) => file.path === "testdata/signing-vectors.json"
      )
    ).toEqual({
      path: "testdata/signing-vectors.json",
      upstream: "apps/strait/testdata/signing-vectors.json",
      sha256: result.expectedHash,
    });
  });

  test("SDK-159: the drift check fails when origin/master changes a pinned file, and passes when it changes none", async () => {
    const result = await run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const strait = yield* fakeStrait;
        const out = yield* fs.makeTempDirectoryScoped({ prefix: "contracts-" });
        const dir = path.join(out, "contracts");
        const pin = yield* update(strait.repo, dir, strait.commit);
        const atPin = yield* checkUpstream(strait.repo, pin, "origin/master");

        yield* writeFiles(strait.repo, {
          "apps/strait/internal/server.go": "package server // v2\n",
        });
        const unrelated = yield* commitAll(strait.repo, "server only");
        const afterUnrelated = yield* checkUpstream(
          strait.repo,
          pin,
          "origin/master"
        );

        yield* writeFiles(strait.repo, {
          "apps/strait/protocol/workflow/v1/testdata/vectors/step-keys.json":
            '{"cases":[1]}\n',
          "apps/strait/protocol/workflow/v1/testdata/vectors/replay.json":
            "{}\n",
        });
        yield* commitAll(strait.repo, "vectors");
        const drift = yield* Effect.flip(
          checkUpstream(strait.repo, pin, "origin/master")
        );
        return { strait, atPin, unrelated, afterUnrelated, drift };
      })
    );

    expect(result.atPin).toBe(result.strait.commit);
    expect(result.afterUnrelated).toBe(result.unrelated);
    expect(result.drift._tag).toBe("SyncContractsError");
    if (result.drift._tag !== "SyncContractsError") {
      return;
    }
    expect(result.drift.code).toBe("contracts.upstream_drift");
    expect(result.drift.message).toContain(
      "changed: protocol/workflow/v1/testdata/vectors/step-keys.json"
    );
    expect(result.drift.message).toContain(
      "new upstream: protocol/workflow/v1/testdata/vectors/replay.json"
    );
  });

  test("a strait tree without a required contract file is refused", async () => {
    const error = await runFailure(
      selectFiles(["apps/strait/proto/worker/v1/worker.proto"])
    );
    expect(error.code).toBe("contracts.source_missing");
    expect(error.message).toContain("apps/docs/api-reference/openapi.json");
  });

  test("the command line takes --update <sha> or --check", async () => {
    expect(await run(parseArgs(["--check"]))).toEqual({ mode: "check" });
    expect(await run(parseArgs(["--update", "59240787e6ab"]))).toEqual({
      mode: "update",
      ref: "59240787e6ab",
    });
    const errors = await Promise.all(
      [[], ["--update"], ["--update", "origin/master"], ["--check", "x"]].map(
        (argv) => runFailure(parseArgs(argv))
      )
    );
    expect(errors.map((error) => error.code)).toEqual([
      "contracts.usage",
      "contracts.usage",
      "contracts.usage",
      "contracts.usage",
    ]);
  });
});
