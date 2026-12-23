/**
 * Registration with the Effect client: the same calls as the Promise functions of `@strait/ts`, as Effects that fail
 * with a `StraitError`.
 *
 * @module
 */
import { ConfigProvider, Effect } from "effect";
import type { StraitError } from "../client/errors";
import type { AnyApp } from "../definition/app";
import type { RegistrationEffectClient } from "./api";
import { apiOf } from "./api";
import { codeVersionFor, environmentOf } from "./code-version";
import { registerWith } from "./core";
import { withDigest } from "./digest";
import type {
  RegisterOptions,
  RegisterResult,
  ResolveCodeVersionOptions,
} from "./types";

/**
 * Brings Strait in line with the jobs, workflows, settings and schedules of an app. Run it after each deploy. It is
 * `register` of `@strait/ts` as an Effect that fails with a `StraitError`.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { makeClient, register } from "@strait/ts/effect";
 * import { app } from "./app";
 *
 * const program = Effect.gen(function* () {
 *   const client = yield* makeClient();
 *   return yield* register(client, app, {
 *     url: "https://shop.example.com/api/strait",
 *     signingSecret: process.env.STRAIT_SIGNING_SECRET,
 *   });
 * });
 * ```
 */
export const register = (
  client: RegistrationEffectClient,
  app: AnyApp,
  options: RegisterOptions
): Effect.Effect<RegisterResult, StraitError> =>
  withDigest(registerWith(apiOf(client), app, options));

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
