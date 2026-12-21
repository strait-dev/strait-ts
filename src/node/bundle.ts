/**
 * The build step of a `serve()` handler: `writeBundle()` writes `.strait/bundle.json`, what the CLI and
 * registration read, and gives its code version, `sha256:` and the hex of the file. At run time
 * `readCodeVersion()` and the worker read the same value back.
 *
 * @module
 */
import {
  Cause,
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Layer,
  ManagedRuntime,
  Option,
  Path,
} from "effect";
import { Digest } from "effect/crypto";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type {
  RegisteredJobLike,
  WorkflowRegistration,
} from "../register/request";
import {
  BUNDLE_FILE,
  bundleBytes,
  codeVersionOf,
  processCodeVersion,
} from "./code-version";
import { NodeFileLayer } from "./node-fs";

/**
 * Options of {@link writeBundle} and {@link bundleCodeVersionFor}.
 *
 * @example
 * ```ts
 * import type { WriteBundleOptions } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * const options: WriteBundleOptions = { url: "https://shop.example.com/api/strait", jobs };
 * ```
 */
export interface WriteBundleOptions {
  /** The root of the project; the file goes in `<cwd>/.strait/bundle.json`. Default: `process.cwd()`. */
  readonly cwd?: string | undefined;
  /** The jobs the handler serves. */
  readonly jobs?: readonly RegisteredJobLike[] | undefined;
  /** The public URL of the `serve()` handler. */
  readonly url: string;
  /** The workflows the handler serves. */
  readonly workflows?: readonly WorkflowRegistration[] | undefined;
}

/**
 * What {@link writeBundle} wrote.
 *
 * @example
 * ```ts
 * import type { WrittenBundle } from "@strait/ts/node";
 *
 * const log = (bundle: WrittenBundle) => console.log(`${bundle.path}: ${bundle.codeVersion}`);
 * ```
 */
export interface WrittenBundle {
  /** `sha256:` and the hex of the file. */
  readonly codeVersion: string;
  /** The absolute path of the file. */
  readonly path: string;
}

const runtime = ManagedRuntime.make(
  Layer.merge(NodeFileLayer, Digest.layerWebCrypto)
);

type BundleServices = FileSystem.FileSystem | Path.Path | Digest.Digest;

/** Runs an Effect of the bundle and gives its value, or rejects with its `StraitError`. */
const run = <A>(effect: Effect.Effect<A, StraitError, BundleServices>) =>
  runtime
    .runPromiseExit(effect)
    .then((exit) =>
      Exit.isSuccess(exit)
        ? exit.value
        : Promise.reject(Cause.squash(exit.cause))
    );

const pathIn = Effect.fnUntraced(function* (cwd: string | undefined) {
  const path = yield* Path.Path;
  return path.resolve(cwd ?? process.cwd(), BUNDLE_FILE);
});

const write = Effect.fn("strait.bundle.write")(
  function* (file: string, bytes: Uint8Array) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFile(file, bytes);
  },
  Effect.catchTag("PlatformError", (error) =>
    Effect.fail(
      straitError(
        "strait.invalid_config",
        `The bundle could not be written (${error.message}). Pass cwd with a folder the build may write to`,
        { field: "cwd" }
      )
    )
  )
);

/**
 * Writes `.strait/bundle.json` for a `serve()` handler and gives its code version. The file is the v2 bundle
 * document with the jobs (each at the handler URL with `?strait_job=<slug>`, with the JSON Schema of its input and
 * output), plus the handler `url` and the workflows in the shape of `POST /v2/workflows/register`. It holds no time:
 * the same code writes the same bytes and the same version. Run it in the build, before the deploy.
 *
 * @example
 * ```ts
 * // scripts/bundle.ts, run by "build": "bun run scripts/bundle.ts && next build"
 * import { writeBundle } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * const { codeVersion } = await writeBundle({ url: "https://shop.example.com/api/strait", jobs });
 * console.log(`code version ${codeVersion}`);
 * ```
 */
export const writeBundle = (
  options: WriteBundleOptions
): Promise<WrittenBundle> =>
  run(
    Effect.gen(function* () {
      const path = yield* pathIn(options.cwd);
      const bytes = yield* bundleBytes(options);
      yield* write(path, bytes);
      return { path, codeVersion: yield* codeVersionOf(bytes) };
    })
  );

/**
 * The code version {@link writeBundle} would give for these definitions, without writing the file. Registration
 * in development uses it when there is no bundle.
 *
 * @example
 * ```ts
 * import { bundleCodeVersionFor } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * const codeVersion = await bundleCodeVersionFor({ url: "http://localhost:3000/api/strait", jobs });
 * ```
 */
export const bundleCodeVersionFor = (
  options: WriteBundleOptions
): Promise<string> => run(Effect.flatMap(bundleBytes(options), codeVersionOf));

/**
 * The code version this process runs: `STRAIT_CODE_VERSION` when it is set, else `sha256:` and the hex of
 * `.strait/bundle.json` when the file is there, else `undefined`.
 *
 * @example
 * ```ts
 * import { readCodeVersion } from "@strait/ts/node";
 *
 * const codeVersion = await readCodeVersion();
 * ```
 */
export const readCodeVersion = (
  options: { readonly cwd?: string | undefined } = {}
): Promise<string | undefined> =>
  run(
    Effect.flatMap(pathIn(options.cwd), processCodeVersion).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.catchTag("ConfigError", () => Effect.succeed(undefined)),
      // The environment as it is now, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
      )
    )
  );
