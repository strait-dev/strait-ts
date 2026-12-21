/**
 * Registration with the Effect client: the same calls as the Promise functions of `@strait/ts`, as Effects that fail
 * with a `StraitError`.
 *
 * @module
 */
import { Effect } from "effect";
import type { RegisterWorkflowsResponse } from "../client/_generated/types";
import type { EffectClient } from "../client/client";
import type { StraitError } from "../client/errors";
import type { EnvironmentId } from "../client/ids";
import type { RegistrationApi } from "./core";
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
  registerWith(apiOf(client, options.environmentId), options);
