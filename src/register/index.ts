/**
 * Registration with the Promise client: `syncJobs` keeps the jobs of a `serve()` handler in step on `/v2/jobs`,
 * `registerWorkflows` sends its workflows and code version to `/v2/workflows/register`, and `register` does both.
 * Run it after a deploy, from a build step or a script, with an API key of the project.
 *
 * @module
 */
import { ConfigProvider, Effect } from "effect";
import type { RegisterWorkflowsResponse } from "../client/_generated/types";
import { callerOf } from "../client/caller";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { EnvironmentId } from "../client/ids";
import type { StraitClient } from "../client/promise";
import { runPromise } from "../client/run-promise";
import { isStraitError } from "../job/context";
import { codeVersionFor, environmentOf } from "./code-version";
import type { RegistrationApi } from "./core";
import {
  pickJob,
  registerWith,
  registerWorkflowsWith,
  syncJobsWith,
} from "./core";
import { withDigest } from "./digest";
import type {
  RegisterOptions,
  RegisterResult,
  RegisterWorkflowsOptions,
  ResolveCodeVersionOptions,
  SyncedJob,
  SyncJobsOptions,
} from "./types";

export {
  jobEndpointUrl,
  type RegisteredJobLike,
  type WorkflowRegistration,
  type WorkflowRetry,
} from "./request";
export type {
  RegisterOptions,
  RegisterResult,
  RegisterWorkflowsOptions,
  ResolveCodeVersionOptions,
  SyncedJob,
  SyncJobsOptions,
} from "./types";

/** The part of the Promise client registration uses. */
type RegistrationPromiseClient = Pick<StraitClient, "jobs" | "workflows">;

const call = <A>(run: () => Promise<A>): Effect.Effect<A, StraitError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isStraitError(cause)
        ? cause
        : straitError(
            "strait.transport",
            cause instanceof Error ? cause.message : String(cause)
          ),
  });

const apiOf = (
  client: RegistrationPromiseClient,
  environmentId: EnvironmentId | undefined
): RegistrationApi => ({
  findJob: (slug) =>
    call(() => client.jobs.list({ query: { slug } })).pipe(
      Effect.map((page) => pickJob(page, slug, environmentId))
    ),
  createJob: (body) => call(() => client.jobs.create({ body })),
  updateJob: (id, body) =>
    call(() => client.jobs.update({ path: { job_id: id }, body })),
  registerWorkflows: (body) => call(() => client.workflows.register({ body })),
});

/**
 * Keeps the jobs of one `serve()` handler in step with the code. Each job is registered at the handler URL with
 * `?strait_job=<slug>`, with its name, description and the JSON Schema of its input and output: a job that is not
 * there is created, one that differs is updated, one that matches is left alone. Run it again with the same code and
 * every job is `unchanged`. A bad key rejects with `authentication_required` before anything is written.
 *
 * @example
 * ```ts
 * import { createClient, syncJobs } from "@strait/ts";
 * import { jobs } from "./jobs";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env.STRAIT_API_KEY ?? "" });
 * const synced = await syncJobs(client, { url: "https://shop.example.com/api/strait", jobs });
 * ```
 */
export const syncJobs = (
  client: RegistrationPromiseClient,
  options: SyncJobsOptions
): Promise<readonly SyncedJob[]> =>
  runPromise(
    syncJobsWith(apiOf(client, options.environmentId), options),
    callerOf(syncJobs)
  );

/**
 * Registers the workflows of one `serve()` handler and its code version with `POST /v2/workflows/register`. The
 * same code version with the same definitions answers `unchanged`; the same code version with other definitions
 * rejects with `code_version_conflict`.
 *
 * @example
 * ```ts
 * import { createClient, registerWorkflows } from "@strait/ts";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env.STRAIT_API_KEY ?? "" });
 * const answer = await registerWorkflows(client, {
 *   url: "https://shop.example.com/api/strait",
 *   codeVersion: process.env.STRAIT_CODE_VERSION ?? "",
 *   workflows: [{ slug: "checkout" }],
 * });
 * ```
 */
export const registerWorkflows = (
  client: RegistrationPromiseClient,
  options: RegisterWorkflowsOptions
): Promise<RegisterWorkflowsResponse> =>
  runPromise(
    registerWorkflowsWith(apiOf(client, undefined), options),
    callerOf(registerWorkflows)
  );

/**
 * Registers a `serve()` handler: its jobs through {@link syncJobs}, then its workflows and code version through
 * {@link registerWorkflows}. It is idempotent: run it after every deploy.
 *
 * @example
 * ```ts
 * import { createClient, register } from "@strait/ts";
 * import { jobs } from "./jobs";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env.STRAIT_API_KEY ?? "" });
 * const result = await register(client, {
 *   url: "https://shop.example.com/api/strait",
 *   codeVersion: process.env.STRAIT_CODE_VERSION,
 *   jobs,
 * });
 * ```
 */
export const register = (
  client: RegistrationPromiseClient,
  options: RegisterOptions
): Promise<RegisterResult> =>
  runPromise(
    withDigest(
      registerWith(apiOf(client, options.environmentId), options)
    ).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        environmentOf(undefined)
      )
    ),
    callerOf(register)
  );

/**
 * The code version of the running code, the one `serve()`, every runtime and the worker report: the `codeVersion`
 * option, else `STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`,
 * `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the
 * canonical JSON of the job and workflow definitions. It reads no file, so it runs on an edge runtime too. A version
 * the protocol refuses rejects with `strait.invalid_config`.
 *
 * @example
 * ```ts
 * import { resolveCodeVersion } from "@strait/ts";
 * import { jobs } from "./jobs";
 *
 * const codeVersion = await resolveCodeVersion({ jobs });
 * console.log(`code version ${codeVersion}`);
 * ```
 */
export const resolveCodeVersion = (
  options: ResolveCodeVersionOptions = {}
): Promise<string> =>
  runPromise(
    withDigest(codeVersionFor(options)).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        environmentOf(options.env)
      )
    ),
    callerOf(resolveCodeVersion)
  );
