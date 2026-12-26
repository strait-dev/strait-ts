/**
 * What registration sends: the body of each job on `/v2/jobs`, and the body of `POST /v2/workflows/register`. The
 * types here name no Effect type, so the Promise entry can show them. Each builder checks its input and throws a
 * `StraitError` of code `strait.invalid_config` that names the field.
 *
 * @module
 */
import { version as SDK_VERSION } from "../../package.json";
import type {
  RegisterWorkflowsRequest,
  RegisterWorkflowsWorkflow,
} from "../client/_generated/types";
import type { AnySchema } from "../definition/carried";
import type { JobSettings, JobSettingsBody } from "../definition/settings";
import { jobSettingsBody, workflowSettingsBody } from "../definition/settings";
import type { JsonSchemaLike } from "../job/schema";
import { jsonSchemaOf } from "../job/schema";
import { WORKFLOW_PROTOCOL } from "../serve/protocol-version";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { jobEndpointUrl } from "./endpoint";
import { invalid } from "./invalid";

/** The most workflows of one registration (`register_workflows` in `limits.json`). */
const MAX_WORKFLOWS = 100;

/** A code version, as `definitions.json` gives it. */
const CODE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,127}$/u;

/** A slug of a new workflow: a letter or a digit, then letters, digits, `.`, `_` and `-`. */
const WORKFLOW_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u;

/**
 * A job as the definitions and registration read it: one of `defineJob`, or the plain object of `serve()` with no more
 * than a slug.
 */
export interface JobEntry {
  readonly description?: string | undefined;
  readonly input?: AnySchema | undefined;
  readonly name?: string | undefined;
  readonly output?: AnySchema | undefined;
  readonly settings?: JobSettings | undefined;
  readonly slug: string;
}

/** Refuses two items with one slug, and an empty slug. */
export const checkSlugs = (
  items: readonly { readonly slug: string }[],
  field: string
): void => {
  const seen = new Set<string>();
  for (const item of items) {
    if (item.slug === "") {
      throw invalid(field, `${field} has an item with an empty slug`);
    }
    if (seen.has(item.slug)) {
      throw invalid(
        field,
        `${field} has two items with the slug "${item.slug}". Give each its own slug`
      );
    }
    seen.add(item.slug);
  }
};

/** The part of a job that its code says, with the names of `POST /v2/jobs`. */
export interface JobFields extends JobSettingsBody {
  readonly description?: string;
  readonly dispatch_mode?: "http" | "worker";
  readonly endpoint_url?: string;
  readonly name: string;
  readonly payload_schema?: JsonSchemaLike;
  readonly result_schema?: JsonSchemaLike;
}

/** The fields of one job that come from its code. `url` is the handler, or `undefined` for a job of a worker. */
export const jobFields = (
  job: JobEntry,
  url: string | undefined
): JobFields => {
  const payload = jsonSchemaOf(job.input, "input");
  const result = jsonSchemaOf(job.output, "output");
  return {
    name: job.name ?? job.slug,
    ...(url === undefined
      ? {}
      : { endpoint_url: jobEndpointUrl(url, job.slug) }),
    ...(job.description === undefined ? {} : { description: job.description }),
    ...(payload === undefined ? {} : { payload_schema: payload }),
    ...(result === undefined ? {} : { result_schema: result }),
    ...jobSettingsBody(job.settings ?? {}, job.slug),
  };
};

/** The body of one workflow in a registration, checked. Its schedules are not in it: they have a route of their own. */
export const workflowBody = (
  workflow: AnyWorkflow
): RegisterWorkflowsWorkflow => {
  // The types refuse it. 0.7 took a plain object with a slug and settings, which has no code to run.
  if (workflow.kind !== "workflow") {
    throw invalid(
      "workflows",
      `The workflow "${workflow.slug}" is not one of defineWorkflow. Since 0.8 its settings are options of defineWorkflow: pass the workflow itself`
    );
  }
  if (!WORKFLOW_SLUG.test(workflow.slug)) {
    throw invalid(
      "workflows",
      `The workflow slug "${workflow.slug}" is not valid. Start it with a letter or a digit and use only letters, digits, ".", "_" and "-"`
    );
  }
  const input = jsonSchemaOf(workflow.input, "input");
  return {
    slug: workflow.slug,
    ...(workflow.name === undefined ? {} : { name: workflow.name }),
    ...(workflow.description === undefined
      ? {}
      : { description: workflow.description }),
    ...(input === undefined ? {} : { input_schema: input }),
    ...workflowSettingsBody(workflow.settings, workflow.slug),
  };
};

/**
 * Checks a code version: 1 to 128 characters, a letter or a digit first, then letters, digits and `._:+/@-`.
 *
 * @example
 * ```ts
 * checkCodeVersion("sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08");
 * ```
 */
export const checkCodeVersion = (codeVersion: string): string => {
  if (!CODE_VERSION.test(codeVersion)) {
    throw invalid(
      "codeVersion",
      `The code version "${codeVersion.slice(0, 140)}" is not valid. Use 1 to 128 letters, digits and ._:+/@-, starting with a letter or a digit, such as a git commit or the sha256: hash of the definitions`
    );
  }
  return codeVersion;
};

/** Checks a signing secret: 32 to 4096 characters. */
export const checkSigningSecret = (secret: string | undefined): void => {
  if (secret !== undefined && (secret.length < 32 || secret.length > 4096)) {
    throw invalid(
      "signingSecret",
      "signingSecret, or STRAIT_SIGNING_SECRET, must be 32 to 4096 characters. Pass the secret that serve() or the worker checks calls with"
    );
  }
};

/** Refuses more workflows than one registration takes. */
export const checkCount = (workflows: readonly AnyWorkflow[]): void => {
  if (workflows.length > MAX_WORKFLOWS) {
    throw invalid(
      "workflows",
      `${workflows.length} workflows are more than one registration takes (${MAX_WORKFLOWS}). Serve them from more than one handler`
    );
  }
};

/** What {@link registerWorkflowsBody} is made of. */
export interface WorkflowsBodyOptions {
  readonly activate?: boolean | undefined;
  readonly codeVersion: string;
  readonly signingSecret?: string | undefined;
  readonly url: string;
  readonly workflows: readonly RegisterWorkflowsWorkflow[];
}

/** The body of `POST /v2/workflows/register`. */
export const registerWorkflowsBody = (
  options: WorkflowsBodyOptions
): RegisterWorkflowsRequest => ({
  protocol: WORKFLOW_PROTOCOL,
  code_version: options.codeVersion,
  url: options.url,
  sdk: { name: "@strait/ts", version: SDK_VERSION },
  workflows: options.workflows,
  ...(options.signingSecret === undefined
    ? {}
    : { signing_secret: options.signingSecret }),
  ...(options.activate === undefined ? {} : { activate: options.activate }),
});
