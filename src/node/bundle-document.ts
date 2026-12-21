/**
 * The document of `.strait/bundle.json`, the file `writeBundle()` writes for the CLI to import. It holds what
 * registration sends (the jobs with their endpoint and schemas, the workflows and the handler URL) and no time, so
 * the same code writes the same bytes. The code version is not read from it: see `register/code-version`.
 * Internal: `./node` reads it.
 *
 * @module
 */
import { Effect, Schema } from "effect";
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
