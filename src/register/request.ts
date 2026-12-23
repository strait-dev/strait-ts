/**
 * What registration sends: the body of each job on `/v2/jobs`, and the body of `POST /v2/workflows/register`. The
 * types here name no Effect type, so the Promise entry can show them. Each builder checks its input and throws a
 * `StraitError` of code `strait.invalid_config` that names the field.
 *
 * @module
 */
import { version as SDK_VERSION } from "../../package.json";
import type {
  CreateJobRequest,
  RegisterWorkflowsRequest,
  RegisterWorkflowsWorkflow,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { EnvironmentId } from "../client/ids";
import type { Duration, DurationRange } from "../duration";
import { readDuration } from "../duration";
import type { JsonSchemaLike, SchemaInput } from "../job/schema";
import { jsonSchemaOf } from "../job/schema";
import { renamedOption } from "../renamed";
import { WORKFLOW_PROTOCOL } from "../serve/protocol-version";
import type { AnyWorkflow } from "../workflow/authoring/types";

/** The most workflows of one registration (`register_workflows` in `limits.json`). */
const MAX_WORKFLOWS = 100;

/** What the server takes for the times of a workflow (`register-request.json`). */
const CALL_TIME: DurationRange = { least: 1000, most: 86_400_000 };
const RUN_TIME: DurationRange = { least: 1000, most: 2_592_000_000 };

/** A code version, as `definitions.json` gives it. */
const CODE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,127}$/u;

/** A slug of a new workflow: a letter or a digit, then letters, digits, `.`, `_` and `-`. */
const WORKFLOW_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u;

/**
 * A job as registration reads it: what `defineJob` gives, or any object with a slug and its schemas.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { RegisteredJobLike } from "@strait/ts";
 *
 * const job: RegisteredJobLike = { slug: "send-email", input: Schema.Struct({ to: Schema.String }) };
 * ```
 */
export interface RegisteredJobLike {
  /** What the job does. */
  readonly description?: string | undefined;
  /** The schema of the input, sent as `payload_schema` when it has a JSON Schema form. */
  readonly input?: SchemaInput<unknown> | undefined;
  /** A name for people. Default: the slug. */
  readonly name?: string | undefined;
  /** The schema of the output, sent as `result_schema` when it has a JSON Schema form. */
  readonly output?: SchemaInput<unknown> | undefined;
  /** The slug, as `?strait_job=` names it. */
  readonly slug: string;
}

/**
 * How Strait retries a workflow run, as the `retry` of a registered workflow.
 *
 * @example
 * ```ts
 * import type { WorkflowRetry } from "@strait/ts";
 *
 * const retry: WorkflowRetry = { maxAttempts: 5, backoff: "exponential", initialDelaySecs: 10 };
 * ```
 */
export interface WorkflowRetry {
  readonly backoff?: "exponential" | "fixed" | "linear" | "custom" | undefined;
  readonly delaysSecs?: readonly number[] | undefined;
  readonly giveUpAfterSecs?: number | undefined;
  readonly initialDelaySecs?: number | undefined;
  readonly jitterPct?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly maxDelaySecs?: number | undefined;
  readonly retryOn?:
    | readonly ("job_error" | "unreachable" | "crash" | "system_error")[]
    | undefined;
}

/**
 * A workflow as registration sends it.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { WorkflowRegistration } from "@strait/ts";
 *
 * const checkout: WorkflowRegistration = {
 *   slug: "checkout",
 *   input: Schema.Struct({ cartId: Schema.String }),
 *   versionGonePolicy: "hold",
 * };
 * ```
 */
export interface WorkflowRegistration {
  /**
   * The time budget of a call: how long one call may start new steps, `"1s"` to `"1d"`. It stops nothing: the step that
   * runs goes on, and then the call hands the run back and Strait calls again.
   */
  readonly budget?: Duration | undefined;
  /**
   * How long one call may take, `"1s"` to `"1d"`. Then the call is stopped, with the step that runs, and Strait calls
   * again. The run goes on.
   */
  readonly callTimeout?: Duration | undefined;
  readonly description?: string | undefined;
  /** The schema of the input, sent as `input_schema` when it has a JSON Schema form. */
  readonly input?: SchemaInput<unknown> | undefined;
  readonly name?: string | undefined;
  readonly retry?: WorkflowRetry | undefined;
  /** How long a whole run may take, its waits included, `"1s"` to `"30d"`. Then the run ends. */
  readonly runTimeout?: Duration | undefined;
  readonly slug: string;
  /**
   * What happens to a run when no deploy has its code version any more: `move_on` pins it to the version that
   * answers, `hold` pauses it until the version is back. Default on the server: `move_on`.
   */
  readonly versionGonePolicy?: "move_on" | "hold" | undefined;
}

/**
 * A workflow as the describe call, the code version hash and registration read it, with the output schema that only
 * the describe answer and the hash have a field for (`result_schema`).
 *
 * @internal
 */
export type WorkflowEntry = WorkflowRegistration & {
  readonly output?: SchemaInput<unknown> | undefined;
};

/**
 * A workflow of `defineWorkflow` as registration reads it: its slug, its name for people, its input schema gives
 * `input_schema` and its output schema `result_schema`. A `WorkflowRegistration` is taken as it is.
 *
 * @internal
 */
export const registrationOf = (
  workflow: AnyWorkflow | WorkflowRegistration
): WorkflowEntry =>
  "kind" in workflow
    ? {
        slug: workflow.slug,
        ...(workflow.name === undefined ? {} : { name: workflow.name }),
        ...(workflow.input === undefined ? {} : { input: workflow.input }),
        ...(workflow.output === undefined ? {} : { output: workflow.output }),
      }
    : workflow;

const invalid = (field: string, what: string): StraitError =>
  straitError("strait.invalid_config", what, { field });

/** The URL of a handler, checked: an absolute `http` or `https` URL. */
export const handlerUrl = (url: string, field = "url"): URL => {
  if (!URL.canParse(url)) {
    throw invalid(
      field,
      `${field} is not an absolute URL. Pass the public URL of the serve() handler, such as https://shop.example.com/api/strait`
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw invalid(
      field,
      `${field} is a ${parsed.protocol} URL. Pass the http or https URL of the serve() handler`
    );
  }
  return parsed;
};

/**
 * The endpoint URL of one job: the handler URL with `?strait_job=<slug>`, which `serve()` routes a call by.
 *
 * @example
 * ```ts
 * import { jobEndpointUrl } from "@strait/ts";
 *
 * jobEndpointUrl("https://shop.example.com/api/strait", "send-email");
 * // "https://shop.example.com/api/strait?strait_job=send-email"
 * ```
 */
export const jobEndpointUrl = (url: string, slug: string): string => {
  const parsed = handlerUrl(url);
  parsed.searchParams.set("strait_job", slug);
  return parsed.toString();
};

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

/** Options of the job body. */
export interface JobBodyOptions {
  readonly environmentId?: EnvironmentId | undefined;
  readonly signingSecret?: string | undefined;
  readonly url: string;
}

/** The part of a job that registration keeps in step: what the code says. */
export interface JobFields {
  readonly description?: string;
  readonly endpoint_url: string;
  readonly name: string;
  readonly payload_schema?: JsonSchemaLike;
  readonly result_schema?: JsonSchemaLike;
}

/** The fields of one job that come from its code. */
export const jobFields = (job: RegisteredJobLike, url: string): JobFields => {
  const payload = jsonSchemaOf(job.input, "input");
  const result = jsonSchemaOf(job.output, "output");
  return {
    name: job.name ?? job.slug,
    endpoint_url: jobEndpointUrl(url, job.slug),
    ...(job.description === undefined ? {} : { description: job.description }),
    ...(payload === undefined ? {} : { payload_schema: payload }),
    ...(result === undefined ? {} : { result_schema: result }),
  };
};

/**
 * The body of `POST /v2/jobs` for one job.
 *
 * @example
 * ```ts
 * const body = createJobBody(sendEmail, { url: "https://shop.example.com/api/strait" });
 * ```
 */
export const createJobBody = (
  job: RegisteredJobLike,
  options: JobBodyOptions
): CreateJobRequest => ({
  slug: job.slug,
  ...jobFields(job, options.url),
  ...(options.signingSecret === undefined
    ? {}
    : { endpoint_signing_secret: options.signingSecret }),
  ...(options.environmentId === undefined
    ? {}
    : { environment_id: options.environmentId }),
});

const retryBody = (retry: WorkflowRetry): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => {
    if (value !== undefined) {
      body[key] = value;
    }
  };
  set("max_attempts", retry.maxAttempts);
  set("backoff", retry.backoff);
  set("initial_delay_secs", retry.initialDelaySecs);
  set("max_delay_secs", retry.maxDelaySecs);
  set("delays_secs", retry.delaysSecs);
  set("jitter_pct", retry.jitterPct);
  set("retry_on", retry.retryOn);
  set("give_up_after_secs", retry.giveUpAfterSecs);
  return body;
};

/** A duration of a workflow in whole milliseconds, or `undefined` when it is left out. */
const workflowTime = (
  workflow: WorkflowRegistration,
  name: "budget" | "callTimeout" | "runTimeout",
  range: DurationRange
): number | undefined => {
  const value = workflow[name];
  if (value === undefined) {
    return;
  }
  const read = readDuration(name, value, range);
  if (typeof read === "number") {
    return read;
  }
  throw invalid(
    "workflows",
    `In the workflow "${workflow.slug}", ${read.what}. ${read.fix}`
  );
};

/** The body of one workflow in a registration, checked. */
export const workflowBody = (
  workflow: WorkflowRegistration
): RegisterWorkflowsWorkflow => {
  if (!WORKFLOW_SLUG.test(workflow.slug)) {
    throw invalid(
      "workflows",
      `The workflow slug "${workflow.slug}" is not valid. Start it with a letter or a digit and use only letters, digits, ".", "_" and "-"`
    );
  }
  const renamed = renamedOption(
    "workflow",
    workflow,
    `The workflow "${workflow.slug}"`
  );
  if (renamed !== undefined) {
    throw invalid("workflows", `${renamed.what}. ${renamed.fix}`);
  }
  const budget = workflowTime(workflow, "budget", CALL_TIME);
  const callTimeout = workflowTime(workflow, "callTimeout", CALL_TIME);
  const runTimeout = workflowTime(workflow, "runTimeout", RUN_TIME);
  const input = jsonSchemaOf(workflow.input, "input");
  return {
    slug: workflow.slug,
    ...(workflow.name === undefined ? {} : { name: workflow.name }),
    ...(workflow.description === undefined
      ? {}
      : { description: workflow.description }),
    ...(input === undefined ? {} : { input_schema: input }),
    ...(workflow.retry === undefined
      ? {}
      : { retry: retryBody(workflow.retry) }),
    ...(budget === undefined ? {} : { budget_ms: budget }),
    ...(callTimeout === undefined ? {} : { timeout_ms: callTimeout }),
    ...(runTimeout === undefined ? {} : { run_timeout_ms: runTimeout }),
    ...(workflow.versionGonePolicy === undefined
      ? {}
      : { version_gone_policy: workflow.versionGonePolicy }),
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

/** Options of {@link registerWorkflowsBody}. */
export interface WorkflowsBodyOptions {
  /** Make a code version that is known current again, for a rollback. */
  readonly activate?: boolean | undefined;
  readonly codeVersion: string;
  readonly signingSecret?: string | undefined;
  readonly url: string;
  readonly workflows: readonly (AnyWorkflow | WorkflowRegistration)[];
}

/**
 * The body of `POST /v2/workflows/register`.
 *
 * @example
 * ```ts
 * const body = registerWorkflowsBody({ url, codeVersion: "sha256:...", workflows: [{ slug: "checkout" }] });
 * ```
 */
export const registerWorkflowsBody = (
  options: WorkflowsBodyOptions
): RegisterWorkflowsRequest => {
  handlerUrl(options.url);
  const workflows = options.workflows.map(registrationOf);
  checkSlugs(workflows, "workflows");
  if (workflows.length > MAX_WORKFLOWS) {
    throw invalid(
      "workflows",
      `${workflows.length} workflows are more than one registration takes (${MAX_WORKFLOWS}). Serve them from more than one handler`
    );
  }
  if (
    options.signingSecret !== undefined &&
    (options.signingSecret.length < 32 || options.signingSecret.length > 4096)
  ) {
    throw invalid(
      "signingSecret",
      "signingSecret must be 32 to 4096 characters. Leave it out and Strait makes one, shown once in the answer"
    );
  }
  return {
    protocol: WORKFLOW_PROTOCOL,
    code_version: checkCodeVersion(options.codeVersion),
    url: options.url,
    sdk: { name: "@strait/ts", version: SDK_VERSION },
    workflows: workflows.map(workflowBody),
    ...(options.signingSecret === undefined
      ? {}
      : { signing_secret: options.signingSecret }),
    ...(options.activate === undefined ? {} : { activate: options.activate }),
  };
};
