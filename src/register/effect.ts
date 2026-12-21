/**
 * Registration with the Effect client: the same calls as the Promise functions of `@strait/ts`, as Effects that fail
 * with a `StraitError`.
 *
 * @module
 */
import { ConfigProvider, Effect } from "effect";
import type { RegisterWorkflowsResponse } from "../client/_generated/types";
import type { EffectClient } from "../client/client";
import type { StraitError } from "../client/errors";
import type { EnvironmentId } from "../client/ids";
import { codeVersionFor, environmentOf } from "./code-version";
import type { RegistrationApi } from "./core";
import { withDigest } from "./digest";
import {
  pickJob,
  registerWith,
  registerWorkflowsWith,
  syncJobsWith,
} from "./core";
import type {
  RegisterOptions,
  RegisterResult,
  RegisterWorkflowsOptions,
  ResolveCodeVersionOptions,
  SyncedJob,
  SyncJobsOptions,
} from "./types";

/** The part of the Effect client registration uses. */
type RegistrationEffectClient = Pick<EffectClient, "jobs" | "workflows">;

const apiOf = (
  client: RegistrationEffectClient,
  environmentId: EnvironmentId | undefined
): RegistrationApi => ({
  findJob: (slug) =>
    client.jobs
      .list({ query: { slug } })
      .pipe(Effect.map((page) => pickJob(page, slug, environmentId))),
  createJob: (body) => client.jobs.create({ body }),
  updateJob: (id, body) => client.jobs.update({ path: { job_id: id }, body }),
  registerWorkflows: (body) => client.workflows.register({ body }),
});

/**
 * Keeps the jobs of one `serve()` handler in step with the code: created, updated or left alone, one by one.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeClient, syncJobs } from "@strait/ts/effect";
 * import { jobs } from "./jobs";
 *
 * const program = Effect.gen(function* () {
 *   const client = yield* makeClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 *   return yield* syncJobs(client, { url: "https://shop.example.com/api/strait", jobs });
 * });
 * ```
 */
export const syncJobs = (
  client: RegistrationEffectClient,
  options: SyncJobsOptions
): Effect.Effect<readonly SyncedJob[], StraitError> =>
  syncJobsWith(apiOf(client, options.environmentId), options);

/**
 * Registers the workflows of one `serve()` handler and its code version.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeClient, registerWorkflows } from "@strait/ts/effect";
 *
 * const program = Effect.gen(function* () {
 *   const client = yield* makeClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 *   return yield* registerWorkflows(client, {
 *     url: "https://shop.example.com/api/strait",
 *     codeVersion: "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
 *     workflows: [{ slug: "checkout" }],
 *   });
 * });
 * ```
 */
export const registerWorkflows = (
  client: RegistrationEffectClient,
  options: RegisterWorkflowsOptions
): Effect.Effect<RegisterWorkflowsResponse, StraitError> =>
  registerWorkflowsWith(apiOf(client, undefined), options);

/**
 * Registers a `serve()` handler: its jobs, then its workflows and code version.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeClient, register } from "@strait/ts/effect";
 * import { jobs } from "./jobs";
 *
 * const program = Effect.gen(function* () {
 *   const client = yield* makeClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 *   return yield* register(client, { url: "https://shop.example.com/api/strait", jobs });
 * });
 * ```
 */
export const register = (
  client: RegistrationEffectClient,
  options: RegisterOptions
): Effect.Effect<RegisterResult, StraitError> =>
  withDigest(registerWith(apiOf(client, options.environmentId), options));

/**
 * The code version of the running code, the one `serve()`, every runtime and the worker report: the `codeVersion`
 * option, else `STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`,
 * `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the
 * canonical JSON of the job and workflow definitions. Variables come from the `ConfigProvider` of the fiber, or
 * from `env` when it is given. A version the protocol refuses fails with `strait.invalid_config`.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { resolveCodeVersion } from "@strait/ts/effect";
 * import { jobs } from "./jobs";
 *
 * const program = Effect.gen(function* () {
 *   const codeVersion = yield* resolveCodeVersion({ jobs });
 *   yield* Effect.log(`code version ${codeVersion}`);
 * });
 * ```
 */
export const resolveCodeVersion = (
  options: ResolveCodeVersionOptions = {}
): Effect.Effect<string, StraitError> => {
  const version = withDigest(codeVersionFor(options));
  return options.env === undefined
    ? version
    : Effect.provideService(
        version,
        ConfigProvider.ConfigProvider,
        environmentOf(options.env)
      );
};
