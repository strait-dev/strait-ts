/**
 * Registration with the Promise client: `register` brings Strait in line with the jobs, workflows, settings and
 * schedules of an app. Run it after a deploy, from a build step or a script, with an API key of the project.
 *
 * @module
 */
import { ConfigProvider, Effect } from "effect";
import { callerOf } from "../client/caller";
import { runPromise } from "../client/run-promise";
import type { AnyApp } from "../definition/app";
import { apiOfPromises } from "./api";
import { codeVersionFor, environmentOf } from "./code-version";
import { registerWith } from "./core";
import { withDigest } from "./digest";
import type {
  RegisterOptions,
  RegisterResult,
  RegistrationPromiseClient,
  ResolveCodeVersionOptions,
} from "./types";

export { jobEndpointUrl } from "./endpoint";
export type {
  RegisterChange,
  RegisteredJob,
  RegisteredSchedule,
  RegisteredWorkflow,
  RegisterOptions,
  RegisterResult,
  RegisterServeOptions,
  RegisterWorkerOptions,
  ResolveCodeVersionOptions,
} from "./types";

/**
 * `register`, with the variables it reads taken from `env` when that is given.
 *
 * @internal
 */
export const registerIn = (
  env: Readonly<Record<string, unknown>> | undefined,
  client: RegistrationPromiseClient,
  app: AnyApp,
  options: RegisterOptions,
  caller: ReturnType<typeof callerOf>
): Promise<RegisterResult> =>
  runPromise(
    withDigest(registerWith(apiOfPromises(client), app, options)).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, environmentOf(env))
    ),
    caller
  );

/**
 * Brings Strait in line with an app: its jobs, workflows, settings and schedules. Run it after each deploy, with `url`
 * for an app behind `serve()` or `worker: true` for one on a worker.
 *
 * It reads what Strait has and writes only what differs, so the same code a second time writes nothing. A setting that
 * the code leaves out is never sent: the dashboard keeps it. A schedule that left the code is deleted, and one that was
 * made by hand is never touched. With `dryRun: true` it writes nothing and gives the same answer.
 *
 * @example
 * ```ts
 * import { createClient, register } from "@strait/ts";
 * import { app } from "./app";
 *
 * const result = await register(createClient(), app, {
 *   url: "https://shop.example.com/api/strait",
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * });
 * for (const job of result.jobs) {
 *   console.log(`${job.slug}: ${job.status}`);
 * }
 * ```
 */
export const register = (
  client: RegistrationPromiseClient,
  app: AnyApp,
  options: RegisterOptions
): Promise<RegisterResult> =>
  registerIn(undefined, client, app, options, callerOf(register));

/**
 * The code version of the running code, the one `serve()`, every runtime and the worker report: the `codeVersion`
 * option, else `STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`,
 * `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the
 * canonical JSON of the job and workflow definitions. It reads no file, so it runs on an edge runtime too. A version
 * the protocol refuses rejects with `strait.invalid_config`.
 *
 * @example
 * ```ts
 * import { resolveCodeVersion } from "@strait/ts/node";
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
