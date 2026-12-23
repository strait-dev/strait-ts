/**
 * The definitions of a deploy, as one document: the input of the code version hash and of the describe answer of
 * `serve()`. It holds the jobs (slug and the JSON Schema of the input and the result) and the workflows in the shape
 * of `POST /v2/workflows/register`, with `result_schema` when a workflow has an output schema, each list sorted by
 * slug. Nothing here names an Effect type.
 *
 * @module
 */
import type { RegisterWorkflowsWorkflow } from "../client/_generated/types";
import type { AnySchema } from "../definition/carried";
import type { JsonSchemaLike } from "../job/schema";
import { jsonSchemaOf } from "../job/schema";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type {
  RegisteredJobLike,
  WorkflowEntry,
  WorkflowRegistration,
} from "./request";
import { checkSlugs, registrationOf, workflowBody } from "./request";

/**
 * The variables in which a host gives the git commit of a build, in the order they are read: Vercel, Cloudflare
 * Pages, Render, Railway, Netlify and GitHub Actions. The first one that is set is the code version when neither
 * the `codeVersion` option nor `STRAIT_CODE_VERSION` is.
 */
export const HOST_COMMIT_VARIABLES = [
  "VERCEL_GIT_COMMIT_SHA",
  "CF_PAGES_COMMIT_SHA",
  "RENDER_GIT_COMMIT",
  "RAILWAY_GIT_COMMIT_SHA",
  "COMMIT_REF",
  "GITHUB_SHA",
] as const;

/**
 * The variables in which a host gives the URL of one build, in the order they are read: Vercel (a host name, read
 * as `https://<host>`), Cloudflare Pages, Netlify and Render.
 */
export const HOST_URL_VARIABLES = [
  "VERCEL_URL",
  "CF_PAGES_URL",
  "DEPLOY_URL",
  "RENDER_EXTERNAL_URL",
] as const;

/** A job in the definitions: its slug and the JSON Schema of its input and of its result, or `null`. */
export interface JobDefinitionEntry {
  readonly input_schema: JsonSchemaLike | null;
  readonly result_schema: JsonSchemaLike | null;
  readonly slug: string;
}

/**
 * A workflow in the definitions: its body of `POST /v2/workflows/register`, and the JSON Schema of its output when it
 * has one. Registration has no field for the output; the describe answer and the hash do.
 */
export type WorkflowDefinitionEntry = RegisterWorkflowsWorkflow & {
  readonly result_schema?: JsonSchemaLike;
};

/** The definitions of a deploy. */
export interface DefinitionsDocument {
  readonly jobs: readonly JobDefinitionEntry[];
  readonly workflows: readonly WorkflowDefinitionEntry[];
}

/**
 * What the definitions are made of: jobs as `defineJob` gives them (or any object with a slug), and workflows as
 * `defineWorkflow` gives them (read as their name and schemas) or as registrations.
 */
export interface DefinitionsInput {
  readonly jobs?:
    | readonly (RegisteredJobLike | { readonly slug: string })[]
    | undefined;
  readonly workflows?:
    | readonly (AnyWorkflow | WorkflowRegistration)[]
    | undefined;
}

const bySlug = <A extends { readonly slug: string }>(items: readonly A[]) =>
  [...items].sort((a, b) => (a.slug < b.slug ? -1 : Number(a.slug > b.slug)));

const schemaOf = (
  job: object,
  key: "input" | "output"
): AnySchema | undefined =>
  key in job
    ? ((job as Record<string, unknown>)[key] as AnySchema | undefined)
    : undefined;

/** A workflow in the definitions: its register body, with `result_schema` when its output has a JSON Schema form. */
const workflowEntry = (workflow: WorkflowEntry): WorkflowDefinitionEntry => {
  const body = workflowBody(workflow);
  const result = jsonSchemaOf(workflow.output, "output");
  return result === undefined ? body : { ...body, result_schema: result };
};

/**
 * The definitions document of jobs and workflows, each list sorted by slug. A job's `input` and `output` give its
 * schemas when they have a JSON Schema form, and so do a workflow's. Two items with one slug throw
 * `strait.invalid_config`.
 */
export const definitionsDocument = (
  input: DefinitionsInput
): DefinitionsDocument => {
  const jobs = input.jobs ?? [];
  const workflows = (input.workflows ?? []).map(registrationOf);
  checkSlugs(jobs, "jobs");
  checkSlugs(workflows, "workflows");
  return {
    jobs: bySlug(jobs).map((job) => ({
      slug: job.slug,
      input_schema: jsonSchemaOf(schemaOf(job, "input"), "input") ?? null,
      result_schema: jsonSchemaOf(schemaOf(job, "output"), "output") ?? null,
    })),
    workflows: bySlug(workflows).map(workflowEntry),
  };
};

/**
 * A JSON value with the keys of every object sorted, the form the code version hash reads. Encoded without spaces,
 * it is the canonical JSON of the value: the same definitions always give the same bytes.
 */
export const sortedKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortedKeys);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : Number(a > b)))
      .map(([key, inner]) => [key, sortedKeys(inner)])
  );
};
