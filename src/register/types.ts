/**
 * The options and results of registration. They name no Effect type, so the Promise entry can show them.
 *
 * @module
 */
import type {
  EnvironmentId,
  JobId,
  ProjectId,
  ScheduleId,
  WorkflowId,
} from "../client/ids";
import type { StraitClient } from "../client/promise";
import type { AnyWorkflow } from "../workflow/authoring/types";

/** The domains registration uses. @internal */
export type RegistrationDomain =
  "jobs" | "rbac" | "runs" | "schedules" | "workflows";

/** The part of the Promise client registration uses. @internal */
export type RegistrationPromiseClient = Pick<StraitClient, RegistrationDomain>;

/** The mistake the compiler names when `register` is given both a URL and `worker`. @internal */
export interface PassUrlForServeOrWorkerNotBoth {
  readonly "~mistake": never;
}

/** The mistake the compiler names for an option that a worker sends itself when it connects. @internal */
export interface OnlyWithUrlTheWorkerSendsItItself {
  readonly "~mistake": never;
}

/** What both kinds of `register` take. */
interface RegisterShared {
  /** With `true`, `register` reads and compares and writes nothing. The answer says what it would do. */
  readonly dryRun?: boolean | undefined;
  /**
   * The environment of the jobs, for a key that reaches more than one. Default: the one of the API key. A slug is unique
   * in a project: when a job of another environment has it, `register` fails with `conflict` and does not touch that job.
   */
  readonly environmentId?: EnvironmentId | undefined;
}

/**
 * Options of `register` for an app behind `serve()`.
 *
 * @example
 * ```ts
 * import type { RegisterServeOptions } from "@strait/ts";
 *
 * const options: RegisterServeOptions = {
 *   url: "https://shop.example.com/api/strait",
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 *   dryRun: true,
 * };
 * ```
 */
export interface RegisterServeOptions extends RegisterShared {
  /**
   * Makes a code version that was registered before current again, for a rollback, and sends the workflows and the URL of
   * each job also when nothing changed. Pass it once when the path of `url` changed and the app has only jobs: Strait
   * does not show the path of a job's URL, so `register` cannot see that change.
   */
  readonly activate?: boolean | undefined;
  /**
   * The code version of this deploy, sent with the workflows. Default: the one `serve()` reports for the same
   * definitions, by the rule of `resolveCodeVersion()`.
   */
  readonly codeVersion?: string | undefined;
  /**
   * The secret that `serve()` checks the calls of Strait with, 32 to 4096 characters. `register` needs it when
   * something is new in Strait, and sends it with a job that is created and with workflows that are registered. A job
   * that exists keeps its secret: change it with `client.jobs.update`. Default: `STRAIT_SIGNING_SECRET`.
   */
  readonly signingSecret?: string | undefined;
  /** The public URL of the `serve()` handler. Each job is called at it with `?strait_job=<slug>`. */
  readonly url: string;
  readonly worker?: PassUrlForServeOrWorkerNotBoth | undefined;
}

/**
 * Options of `register` for an app that runs on `createWorker()`. The jobs have no URL. The worker registers its
 * workflows itself when it connects, so start it once before you register the schedules of a workflow.
 *
 * @example
 * ```ts
 * import type { RegisterWorkerOptions } from "@strait/ts";
 *
 * const options: RegisterWorkerOptions = { worker: true };
 * ```
 */
export interface RegisterWorkerOptions extends RegisterShared {
  readonly activate?: OnlyWithUrlTheWorkerSendsItItself | undefined;
  readonly codeVersion?: OnlyWithUrlTheWorkerSendsItItself | undefined;
  /**
   * The secret that the worker checks its jobs with. Sent with a job that is created; one that exists keeps its secret.
   * Default: `STRAIT_SIGNING_SECRET`, as for the worker. With neither, Strait makes a secret that nobody sees, and the
   * worker must run without one.
   */
  readonly signingSecret?: string | undefined;
  readonly url?: PassUrlForServeOrWorkerNotBoth | undefined;
  /** The app runs on a worker. */
  readonly worker: true;
}

/**
 * Options of `register`: a `url` for an app behind `serve()`, or `worker: true` for one on a worker. One of the two is
 * required, so a URL that is forgotten never turns the jobs of a handler into jobs of a worker.
 *
 * @example
 * ```ts
 * import type { RegisterOptions } from "@strait/ts";
 *
 * const url = process.env.HANDLER_URL;
 * const options: RegisterOptions = url === undefined ? { worker: true } : { url };
 * ```
 */
export type RegisterOptions = RegisterServeOptions | RegisterWorkerOptions;

/**
 * A field that `register` changed, or would change. `field` is its name in the code, such as `retry.maxAttempts`.
 * Durations are texts such as `"5m"`. `from` is `null` when Strait had no value.
 *
 * @example
 * ```ts
 * import type { RegisterChange } from "@strait/ts";
 *
 * const line = ({ field, from, to }: RegisterChange) => `${field}: ${JSON.stringify(from)} -> ${JSON.stringify(to)}`;
 * ```
 */
export interface RegisterChange {
  readonly field: string;
  readonly from: unknown;
  readonly to: unknown;
}

/**
 * A job in the answer of `register`.
 *
 * @example
 * ```ts
 * import type { RegisteredJob } from "@strait/ts";
 *
 * const line = (job: RegisteredJob) => `${job.slug}: ${job.status}`;
 * ```
 */
export interface RegisteredJob {
  /** What an update changed. */
  readonly changes: readonly RegisterChange[];
  /** The id of the job. A job that a dry run would create has none. */
  readonly id?: JobId | undefined;
  readonly slug: string;
  readonly status: "created" | "updated" | "unchanged";
}

/**
 * A workflow in the answer of `register`. It is `not_registered` when its worker never connected: Strait learns of a
 * workflow of a worker from the worker.
 *
 * @example
 * ```ts
 * import type { RegisteredWorkflow } from "@strait/ts";
 *
 * const waits = (workflow: RegisteredWorkflow) => workflow.status === "not_registered";
 * ```
 */
export interface RegisteredWorkflow {
  /** What an update changed. */
  readonly changes: readonly RegisterChange[];
  /**
   * Whether new runs start on the code version of this deploy. It is `false` for a version that was registered before
   * and is not the current one: pass `activate: true` to roll back to it. Left out for a workflow of a worker.
   */
  readonly current?: boolean | undefined;
  readonly id?: WorkflowId | undefined;
  readonly slug: string;
  readonly status: "created" | "updated" | "unchanged" | "not_registered";
}

/**
 * A schedule in the answer of `register`. Only schedules made by code are in it.
 *
 * @example
 * ```ts
 * import type { RegisteredSchedule } from "@strait/ts";
 *
 * const line = ({ name, status, target }: RegisteredSchedule) => `${target.kind} ${target.slug}/${name}: ${status}`;
 * ```
 */
export interface RegisteredSchedule {
  /** What an update changed. */
  readonly changes: readonly RegisterChange[];
  readonly id?: ScheduleId | undefined;
  /** The name in the code. In Strait it starts with `code:`. */
  readonly name: string;
  /** `not_registered` when it waits for its workflow, which Strait does not know yet. */
  readonly status:
    | "created"
    | "updated"
    | "unchanged"
    | "deleted"
    | "not_registered";
  /** What it starts. */
  readonly target: {
    readonly kind: "job" | "workflow";
    readonly slug: string;
  };
}

/**
 * What `register` did, or would do in a dry run: where, and each job, workflow and schedule. It holds no secret.
 *
 * @example
 * ```ts
 * import type { RegisterResult } from "@strait/ts";
 *
 * const created = (result: RegisterResult) => result.jobs.filter((job) => job.status === "created").length;
 * ```
 */
export interface RegisterResult {
  /** The code version of the workflows, when the app has any behind `serve()`. */
  readonly codeVersion?: string | undefined;
  /** Whether this was a dry run, which wrote nothing. */
  readonly dryRun: boolean;
  /** The environment, when the key or the options name one. */
  readonly environmentId?: EnvironmentId | undefined;
  readonly jobs: readonly RegisteredJob[];
  /** The project of the API key. */
  readonly projectId?: ProjectId | undefined;
  readonly schedules: readonly RegisteredSchedule[];
  readonly workflows: readonly RegisteredWorkflow[];
}

/**
 * Options of `resolveCodeVersion`: the definitions the running code serves, and where the variables are read.
 *
 * @example
 * ```ts
 * import type { ResolveCodeVersionOptions } from "@strait/ts/node";
 * import { app } from "./app";
 *
 * const options: ResolveCodeVersionOptions = { jobs: app.jobs, workflows: app.workflows };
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
  /** The jobs the code serves, as `serve()` takes them. */
  readonly jobs?: readonly { readonly slug: string }[] | undefined;
  /** The workflows the code serves. Their schemas and settings are part of the hash. */
  readonly workflows?: readonly AnyWorkflow[] | undefined;
}
