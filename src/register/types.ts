/**
 * The options and results of registration. They name no Effect type, so the Promise entry can show them.
 *
 * @module
 */
import type { RegisterWorkflowsResponse } from "../client/_generated/types";
import type { EnvironmentId, JobId } from "../client/ids";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { RegisteredJobLike, WorkflowRegistration } from "./request";

/**
 * What happened to one job: `created`, `updated` (the code changed its name, description, endpoint or schemas) or
 * `unchanged`.
 *
 * @example
 * ```ts
 * import { JobId, type SyncedJob } from "@strait/ts";
 *
 * const synced: SyncedJob = { slug: "send-email", id: JobId("job_1"), status: "unchanged" };
 * ```
 */
export interface SyncedJob {
  readonly id: JobId;
  readonly slug: string;
  readonly status: "created" | "updated" | "unchanged";
}

/**
 * Options of `syncJobs`.
 *
 * @example
 * ```ts
 * import type { SyncJobsOptions } from "@strait/ts";
 * import { jobs } from "./jobs";
 *
 * const options: SyncJobsOptions = { url: "https://shop.example.com/api/strait", jobs };
 * ```
 */
export interface SyncJobsOptions {
  /** The environment the jobs belong to, when the key reaches more than one. */
  readonly environmentId?: EnvironmentId | undefined;
  /** The jobs the handler at `url` serves. */
  readonly jobs: readonly RegisteredJobLike[];
  /**
   * The endpoint signing secret of a job that is created. Left out, Strait makes one. It is only sent on create: a
   * job that exists keeps its secret, and a sync never changes it; rotate it with `client.jobs.updateEndpoint`.
   */
  readonly signingSecret?: string | undefined;
  /** The public URL of the `serve()` handler. Each job is registered at it with `?strait_job=<slug>`. */
  readonly url: string;
}

/**
 * Options of `registerWorkflows`.
 *
 * @example
 * ```ts
 * import type { RegisterWorkflowsOptions } from "@strait/ts";
 *
 * const options: RegisterWorkflowsOptions = {
 *   url: "https://shop.example.com/api/strait",
 *   codeVersion: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
 *   workflows: [{ slug: "checkout" }],
 * };
 * ```
 */
export interface RegisterWorkflowsOptions {
  /** Make a code version that was registered before current again, for a rollback. */
  readonly activate?: boolean | undefined;
  /** The code version of this deploy: what `resolveCodeVersion()` gives for the running code. */
  readonly codeVersion: string;
  /** The signing secret of the handler, 32 to 4096 characters. Left out, Strait makes one, shown once. */
  readonly signingSecret?: string | undefined;
  /** The public URL of the `serve()` handler. */
  readonly url: string;
  /**
   * The workflows the handler serves: 1 to 100. A workflow of `defineWorkflow` is read as `serve()` reads it: its
   * slug is sent as it is and its input schema gives `input_schema`.
   */
  readonly workflows: readonly (AnyWorkflow | WorkflowRegistration)[];
}

/**
 * Options of `register`: the jobs and the workflows of one handler.
 *
 * @example
 * ```ts
 * import type { RegisterOptions } from "@strait/ts";
 * import { jobs } from "./jobs";
 *
 * const options: RegisterOptions = {
 *   url: "https://shop.example.com/api/strait",
 *   codeVersion: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
 *   jobs,
 *   workflows: [{ slug: "checkout" }],
 * };
 * ```
 */
export interface RegisterOptions {
  /** Make a code version that was registered before current again, for a rollback. */
  readonly activate?: boolean | undefined;
  /**
   * The code version of this deploy, sent with the workflows. Default: the one `serve()` reports for the same
   * definitions, by the rule of `resolveCodeVersion()`.
   */
  readonly codeVersion?: string | undefined;
  /** The environment of the jobs; left out, the one of the API key. */
  readonly environmentId?: EnvironmentId | undefined;
  /** The jobs the handler at `url` serves. */
  readonly jobs?: readonly RegisteredJobLike[] | undefined;
  /**
   * The signing secret of a job that is created and of the workflows. Left out, Strait makes one. It is only sent
   * on create: a job that exists keeps its secret; rotate it with `client.jobs.updateEndpoint`.
   */
  readonly signingSecret?: string | undefined;
  /** The public URL of the `serve()` handler. */
  readonly url: string;
  /**
   * The workflows the handler serves, as `serve()` takes them: a workflow of `defineWorkflow` is read as its slug
   * and its schemas, so the code version is the one `serve()` reports.
   */
  readonly workflows?:
    | readonly (AnyWorkflow | WorkflowRegistration)[]
    | undefined;
}

/**
 * Options of `resolveCodeVersion`: the definitions the running code serves, and where the variables are read.
 *
 * @example
 * ```ts
 * import type { ResolveCodeVersionOptions } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * const options: ResolveCodeVersionOptions = { jobs, workflows: [{ slug: "checkout" }] };
 * ```
 */
export interface ResolveCodeVersionOptions {
  /** A code version to take as it is, checked against the protocol. */
  readonly codeVersion?: string | undefined;
  /**
   * The variables to read `STRAIT_CODE_VERSION` and the host's commit from, such as the `env` of a Cloudflare
   * Worker. Default: the environment of the process.
   */
  readonly env?: Readonly<Record<string, unknown>> | undefined;
  /** The jobs the code serves. */
  readonly jobs?:
    | readonly (RegisteredJobLike | { readonly slug: string })[]
    | undefined;
  /**
   * The workflows the code serves, as `serve()` takes them: a workflow of `defineWorkflow` is read as its slug and
   * its schemas, which are part of the hash.
   */
  readonly workflows?:
    | readonly (AnyWorkflow | WorkflowRegistration)[]
    | undefined;
}

/**
 * What `register` did: each job, and the server's answer for the workflows when there were any.
 *
 * @example
 * ```ts
 * import type { RegisterResult } from "@strait/ts";
 *
 * const created = (result: RegisterResult) => result.jobs.filter((job) => job.status === "created").length;
 * ```
 */
export interface RegisterResult {
  readonly jobs: readonly SyncedJob[];
  readonly workflows?: RegisterWorkflowsResponse | undefined;
}
