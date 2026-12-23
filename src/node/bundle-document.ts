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
import { scheduleBodies } from "../definition/settings";
import { isStraitError } from "../job/context";
import type { AnyJob } from "../job/types";
import { bySlug } from "../register/definitions";
import { handlerUrl } from "../register/endpoint";
import {
  checkCount,
  checkSlugs,
  jobFields,
  workflowBody,
} from "../register/request";
import type { AnyWorkflow } from "../workflow/authoring/types";

/** Where the bundle is, from the root of the project. */
export const BUNDLE_FILE = ".strait/bundle.json";

/** What a bundle is made of. */
export interface BundleInput {
  readonly jobs?: readonly AnyJob[] | undefined;
  readonly url: string;
  readonly workflows?: readonly AnyWorkflow[] | undefined;
}

/** The schedules of a definition, each with what it starts. */
const schedulesOf = (
  kind: "job" | "workflow",
  definition: AnyJob | AnyWorkflow
) =>
  scheduleBodies(
    definition.settings.schedules,
    `${kind} "${definition.slug}"`
  ).map((schedule) => ({
    target_kind: kind,
    target_slug: definition.slug,
    ...schedule,
  }));

/**
 * The bundle document: the v2 bundle format (`version` and `resources.jobs`, as `strait bundle` reads it), plus
 * `url` and `workflows` in the shape of `POST /v2/workflows/register`. A setting of a job is in it when the code sets it,
 * and `resources.schedules` when the code has schedules. Jobs and workflows are sorted by slug, so the
 * order of the code does not change the version.
 */
export const bundleDocument = (input: BundleInput) => {
  handlerUrl(input.url);
  const jobs = input.jobs ?? [];
  const workflows = input.workflows ?? [];
  checkSlugs(jobs, "jobs");
  checkSlugs(workflows, "workflows");
  checkCount(workflows);
  const schedules = [
    ...bySlug(jobs).flatMap((job) => schedulesOf("job", job)),
    ...bySlug(workflows).flatMap((workflow) =>
      schedulesOf("workflow", workflow)
    ),
  ];
  return {
    version: "2",
    resources: {
      jobs: bySlug(jobs).map((job) => ({
        slug: job.slug,
        ...jobFields(job, input.url),
      })),
      ...(schedules.length === 0 ? {} : { schedules }),
    },
    url: input.url,
    workflows: bySlug(workflows).map(workflowBody),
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
