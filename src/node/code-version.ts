/**
 * The code version of a build: `sha256:` and the hex of `.strait/bundle.json`, the file `writeBundle()` writes.
 * The bundle document holds what registration sends (the jobs with their endpoint and schemas, the workflows and
 * the handler URL) and no time, so the same code gives the same file and the same version, and a change to a
 * definition gives a new one. Internal: `./node` and the worker read it.
 *
 * @module
 */
import { Config, Effect, FileSystem, Option, Schema } from "effect";
import { Digest } from "effect/crypto";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { isStraitError } from "../job/context";
import type {
  RegisteredJobLike,
  WorkflowRegistration,
} from "../register/request";
import {
  checkSlugs,
  handlerUrl,
  jobFields,
  registerWorkflowsBody,
} from "../register/request";

/** Where the bundle is, from the root of the project. */
export const BUNDLE_FILE = ".strait/bundle.json";

/** What a bundle is made of. */
export interface BundleInput {
  readonly jobs?: readonly RegisteredJobLike[] | undefined;
  readonly url: string;
  readonly workflows?: readonly WorkflowRegistration[] | undefined;
}

/** A code version that only exists to build the workflow bodies: the bundle holds none. */
const PLACEHOLDER_VERSION = "bundle";

const bySlug = <A extends { readonly slug: string }>(items: readonly A[]) =>
  [...items].sort((a, b) => (a.slug < b.slug ? -1 : Number(a.slug > b.slug)));

/**
 * The bundle document: the v2 bundle format (`version` and `resources.jobs`, as `strait bundle` reads it), plus
 * `url` and `workflows` in the shape of `POST /v2/workflows/register`. Jobs and workflows are sorted by slug, so the
 * order of the code does not change the version.
 */
export const bundleDocument = (input: BundleInput) => {
  handlerUrl(input.url);
  const jobs = input.jobs ?? [];
  const workflows = input.workflows ?? [];
  checkSlugs(jobs, "jobs");
  const body =
    workflows.length === 0
      ? undefined
      : registerWorkflowsBody({
          url: input.url,
          codeVersion: PLACEHOLDER_VERSION,
          workflows: bySlug(workflows),
        });
  return {
    version: "2",
    resources: {
      jobs: bySlug(jobs).map((job) => ({
        slug: job.slug,
        ...jobFields(job, input.url),
      })),
    },
    url: input.url,
    workflows: body?.workflows ?? [],
  };
};

const BundleJson = Schema.fromJsonString(Schema.Unknown, { space: 2 });

/** The bytes of the bundle file of these definitions. */
export const bundleBytes = Effect.fn("strait.bundle.bytes")(function* (
  input: BundleInput
) {
  const document = yield* Effect.try({
    try: () => bundleDocument(input),
    catch: (cause): StraitError =>
      isStraitError(cause)
        ? cause
        : straitError("strait.invalid_config", String(cause)),
  });
  const text = yield* Schema.encodeEffect(BundleJson)(document).pipe(
    Effect.mapError((error) =>
      straitError(
        "strait.invalid_config",
        `The bundle could not be written as JSON: ${error.message}`
      )
    )
  );
  return new TextEncoder().encode(`${text}\n`);
});

/** The code version of the bytes of a bundle file: `sha256:` and their hex. */
export const codeVersionOf = Effect.fn("strait.bundle.codeVersion")(function* (
  bytes: Uint8Array
) {
  const digest = yield* Digest.Digest;
  return `sha256:${yield* digest.digestHex(Digest.sha256, bytes)}`;
});

/**
 * The code version of the bundle file at `path`, or `None` when there is no file. A file that cannot be read fails
 * with `strait.invalid_config`.
 */
export const bundleCodeVersion = Effect.fn("strait.bundle.read")(function* (
  path: string
) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(Option.none<Uint8Array>())
        : Effect.fail(
            straitError(
              "strait.invalid_config",
              `${path} could not be read (${error.message}). Write it again with writeBundle(), or set STRAIT_CODE_VERSION`,
              { field: BUNDLE_FILE }
            )
          )
    )
  );
  if (Option.isNone(bytes)) {
    return Option.none<string>();
  }
  return Option.some(yield* codeVersionOf(bytes.value));
});

/**
 * The code version of a process: `STRAIT_CODE_VERSION` when it is set, else the hash of the bundle file at `path`
 * when there is one, else `None`.
 */
export const processCodeVersion = Effect.fn("strait.bundle.processCodeVersion")(
  function* (path: string) {
    const fromEnv = yield* Config.option(Config.String("STRAIT_CODE_VERSION"));
    if (Option.isSome(fromEnv) && fromEnv.value !== "") {
      return fromEnv;
    }
    return yield* bundleCodeVersion(path);
  }
);
