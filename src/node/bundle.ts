/**
 * The build step of a `serve()` handler: `writeBundle()` writes `.strait/bundle.json`, the file the CLI imports,
 * and gives the code version of the build by the rule of `resolveCodeVersion()`, the one `serve()` reports at run
 * time. The version is not a hash of the file.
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
  Path,
} from "effect";
import { Digest } from "effect/crypto";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { AnyJob } from "../job/types";
import { codeVersionFor } from "../register/code-version";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { BUNDLE_FILE, bundleBytes } from "./bundle-document";
import { NodeFileLayer } from "./node-fs";

/**
 * Options of {@link writeBundle}.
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
  /** A code version to report as it is. Default: `STRAIT_CODE_VERSION`, the host's git commit or the definitions hash. */
  readonly codeVersion?: string | undefined;
  /** The root of the project; the file goes in `<cwd>/.strait/bundle.json`. Default: `process.cwd()`. */
  readonly cwd?: string | undefined;
  /** The jobs the handler serves. */
  readonly jobs?: readonly AnyJob[] | undefined;
  /** The public URL of the `serve()` handler. */
  readonly url: string;
  /** The workflows the handler serves. */
  readonly workflows?: readonly AnyWorkflow[] | undefined;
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
  /** The code version of the build, the one `serve()` reports for the same definitions. */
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
 * Writes `.strait/bundle.json` for a `serve()` handler, the file the CLI imports, and gives the code version of the
 * build. The file is the v2 bundle document with the jobs (each at the handler URL with `?strait_job=<slug>`, with
 * the JSON Schema of its input and output and the settings that its code sets), the schedules, the handler `url` and the
 * workflows in the shape of `POST /v2/workflows/register`. It holds no time, so the same code writes the same bytes, and
 * it leaves out `exported_at`, `source_project_id` and each setting that the code does not set: the CLI fills
 * `max_attempts` and `timeout_secs` on import. The code
 * version is the one `serve()` reports: the `codeVersion` option, `STRAIT_CODE_VERSION`, the host's git commit, else
 * `sha256:` and the hex of the canonical JSON of the definitions. Run it in the build, before the deploy.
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
      const codeVersion = yield* codeVersionFor(options);
      return { path, codeVersion };
    }).pipe(
      // The environment as it is now, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
      )
    )
  );
