/**
 * The environment of a Strait app, as the CLI sets it in dev and a host sets it in production: `STRAIT_API_URL`,
 * `STRAIT_API_KEY`, `STRAIT_WORKER_ADDR`, `STRAIT_SIGNING_SECRET`, `STRAIT_CODE_VERSION` and `STRAIT_ALLOW_HTTP`. There
 * is no config file: every setting is an option or one of these variables.
 *
 * @module
 */
import { Cause, Config, ConfigProvider, Effect, Exit, Option } from "effect";
import { callerOf } from "../client/caller";
import { straitError } from "../client/errors";
import type { FetchLike, StraitClient } from "../client/promise";
import { createClient } from "../client/promise";
import type { AnyApp } from "../definition/app";
import { registerIn, resolveCodeVersion } from "../register/index";
import type {
  RegisterResult,
  RegisterServeOptions,
  RegisterWorkerOptions,
} from "../register/types";
import { API_URL_HINT, allowHttpFromEnv } from "../strait-env";

/**
 * The settings the environment gives, each `undefined` when its variable is not set.
 *
 * @example
 * ```ts
 * import { readStraitEnv, type StraitEnv } from "@strait/ts/node";
 *
 * const env: StraitEnv = readStraitEnv();
 * if (env.workerAddress === undefined) console.log("no worker gateway in this environment");
 * ```
 */
export interface StraitEnv {
  /** `STRAIT_ALLOW_HTTP`: whether plain `http://` is allowed for a Strait that is not local. */
  readonly allowHttp: boolean;
  /** `STRAIT_API_KEY`: the API key of the project. */
  readonly apiKey: string | undefined;
  /** `STRAIT_API_URL`, or its older name `STRAIT_BASE_URL`: the URL of your Strait server. */
  readonly apiUrl: string | undefined;
  /** `STRAIT_CODE_VERSION`: the code version of this deploy, when the host sets it. */
  readonly codeVersion: string | undefined;
  /** `STRAIT_SIGNING_SECRET`: the secret Strait signs the calls of the handler with. */
  readonly signingSecret: string | undefined;
  /** `STRAIT_TIMEOUT_MS`: the timeout of one API request. {@link registerFromEnv} uses it; pass it to `createClient` yourself. */
  readonly timeoutMs: number | undefined;
  /** `STRAIT_WORKER_ADDR`: the worker gateway, such as `localhost:50051`. */
  readonly workerAddress: string | undefined;
}

const text = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value !== ""))
  );

const StraitEnvConfig = Config.all({
  apiUrl: text("STRAIT_API_URL"),
  baseUrl: text("STRAIT_BASE_URL"),
  apiKey: text("STRAIT_API_KEY"),
  workerAddress: text("STRAIT_WORKER_ADDR"),
  signingSecret: text("STRAIT_SIGNING_SECRET"),
  codeVersion: text("STRAIT_CODE_VERSION"),
  timeoutMs: Config.option(Config.Int("STRAIT_TIMEOUT_MS")),
});

/** The environment the variables are read from: the one given, else the environment of the process. */
const providerOf = (
  env: Readonly<Record<string, string | undefined>> | undefined
) =>
  env === undefined
    ? ConfigProvider.fromEnv()
    : ConfigProvider.fromEnvRecord({ ...env });

/**
 * Reads the Strait settings of the environment. A `STRAIT_TIMEOUT_MS` that is not a whole number throws a
 * `StraitError` of code `strait.invalid_config`.
 *
 * @param env - The variables to read. Default: the environment of the process.
 *
 * @example
 * ```ts
 * import { readStraitEnv } from "@strait/ts/node";
 *
 * const { apiUrl, apiKey } = readStraitEnv();
 * const local = readStraitEnv({ STRAIT_API_URL: "http://localhost:8080", STRAIT_API_KEY: "strait_dev_key" });
 * ```
 */
export const readStraitEnv = (
  env?: Readonly<Record<string, string | undefined>>
): StraitEnv => {
  const exit = Effect.runSyncExit(
    Effect.gen(function* () {
      return {
        ...(yield* StraitEnvConfig),
        allowHttp: yield* allowHttpFromEnv,
      };
    }).pipe(
      Effect.map(
        (read): StraitEnv => ({
          allowHttp: read.allowHttp,
          apiUrl: Option.getOrUndefined(
            Option.orElse(read.apiUrl, () => read.baseUrl)
          ),
          apiKey: Option.getOrUndefined(read.apiKey),
          workerAddress: Option.getOrUndefined(read.workerAddress),
          signingSecret: Option.getOrUndefined(read.signingSecret),
          codeVersion: Option.getOrUndefined(read.codeVersion),
          timeoutMs: Option.getOrUndefined(
            Option.filter(read.timeoutMs, (value) => value > 0)
          ),
        })
      ),
      Effect.catchTag("ConfigError", (error) =>
        Effect.fail(
          straitError(
            "strait.invalid_config",
            `The Strait environment could not be read (${error.message}). Set STRAIT_TIMEOUT_MS to a whole number of milliseconds, or unset it`,
            { field: "STRAIT_TIMEOUT_MS" }
          )
        )
      ),
      Effect.provideService(ConfigProvider.ConfigProvider, providerOf(env))
    )
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  throw Cause.squash(exit.cause);
};

/** The client of {@link registerFromEnv}, which may read an environment of its own. */
const clientOf = (
  env: StraitEnv,
  fetch: FetchLike | undefined
): StraitClient => {
  if (env.apiKey === undefined) {
    throw straitError(
      "strait.invalid_config",
      "STRAIT_API_KEY is not set. Set it to an API key of the project; strait dev sets it for you",
      { field: "STRAIT_API_KEY" }
    );
  }
  if (env.apiUrl === undefined) {
    throw straitError(
      "strait.invalid_config",
      `STRAIT_API_URL is not set. To fix it, ${API_URL_HINT}; strait dev sets it for you`,
      { field: "STRAIT_API_URL" }
    );
  }
  return createClient({
    allowHttp: env.allowHttp,
    apiUrl: env.apiUrl,
    apiKey: env.apiKey,
    fetch,
    timeout: env.timeoutMs,
  });
};

/** What {@link registerFromEnv} reads besides the options of `register`. */
interface FromEnv {
  /** The variables to read. Default: the environment of the process. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** The fetch to send with, for tests. */
  readonly fetch?: FetchLike | undefined;
}

/**
 * Options of {@link registerFromEnv}: those of `register`, without the signing secret, which comes from the
 * environment.
 *
 * @example
 * ```ts
 * import type { RegisterFromEnvOptions } from "@strait/ts/node";
 *
 * const options: RegisterFromEnvOptions = { url: "http://localhost:3000/api/strait" };
 * ```
 */
export type RegisterFromEnvOptions = FromEnv &
  (
    | Omit<RegisterServeOptions, "signingSecret">
    | Omit<RegisterWorkerOptions, "signingSecret">
  );

/**
 * `register` with the settings of the environment, for dev: a client from `STRAIT_API_KEY`, `STRAIT_API_URL` and
 * `STRAIT_TIMEOUT_MS`, `STRAIT_SIGNING_SECRET` as the signing secret, and the code version `serve()` reports
 * (`STRAIT_CODE_VERSION`, the host's git commit or the hash of the definitions). Call it when the dev server starts: a
 * reload runs the module again, which registers again, and the same definitions write nothing.
 *
 * @example
 * ```ts
 * import { registerFromEnv } from "@strait/ts/node";
 * import { app } from "./app";
 *
 * if (process.env.NODE_ENV === "development") {
 *   await registerFromEnv(app, { url: "http://localhost:3000/api/strait" });
 * }
 * ```
 */
export const registerFromEnv = (
  app: AnyApp,
  options: RegisterFromEnvOptions
): Promise<RegisterResult> => {
  const caller = callerOf(registerFromEnv);
  return Promise.resolve(options).then((given) => {
    const { env: variables, fetch, ...rest } = given;
    const env = readStraitEnv(variables);
    const client = clientOf(env, fetch);
    const { signingSecret } = env;
    if (rest.worker === true) {
      return registerIn(
        variables,
        client,
        app,
        { ...rest, signingSecret },
        caller
      );
    }
    return resolveCodeVersion({
      codeVersion: rest.codeVersion,
      env: variables,
      jobs: app.jobs,
      workflows: app.workflows,
    }).then((codeVersion) =>
      registerIn(
        variables,
        client,
        app,
        { ...rest, codeVersion, signingSecret },
        caller
      )
    );
  });
};
