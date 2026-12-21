/**
 * The options and results of registration. They name no Effect type, so the Promise entry can show them.
 *
 * @module
 */
import type { RegisterWorkflowsResponse } from "../client/_generated/types";
import type { EnvironmentId, JobId } from "../client/ids";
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
   * The endpoint signing secret of a job that is created. Left out, Strait makes one. A job that exists keeps its
   * secret: rotate it with `client.jobs.updateEndpoint`.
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
  /** The code version of this deploy: what `writeBundle()` gives, or `STRAIT_CODE_VERSION`. */
  readonly codeVersion: string;
  /** The signing secret of the handler, 32 to 4096 characters. Left out, Strait makes one, shown once. */
  readonly signingSecret?: string | undefined;
  /** The public URL of the `serve()` handler. */
  readonly url: string;
  /** The workflows the handler serves: 1 to 100. */
  readonly workflows: readonly WorkflowRegistration[];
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
  readonly activate?: boolean | undefined;
  /** The code version of this deploy. Needed when there are workflows. */
  readonly codeVersion?: string | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly jobs?: readonly RegisteredJobLike[] | undefined;
  readonly signingSecret?: string | undefined;
  readonly url: string;
  readonly workflows?: readonly WorkflowRegistration[] | undefined;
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
