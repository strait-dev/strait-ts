/**
 * The environment of a Strait app, as the CLI sets it in dev and a host sets it in production: `STRAIT_API_URL`,
 * `STRAIT_API_KEY`, `STRAIT_WORKER_ADDR`, `STRAIT_SIGNING_SECRET` and `STRAIT_CODE_VERSION`. There is no config
 * file: every setting is an option or one of these variables.
 *
 * @module
 */
import { Cause, Config, ConfigProvider, Effect, Exit, Option } from "effect";
import { straitError } from "../client/errors";
import type { EnvironmentId } from "../client/ids";
import type { FetchLike, StraitClient } from "../client/promise";
import { createClient } from "../client/promise";
import { register, resolveCodeVersion } from "../register/index";
import type {
  RegisteredJobLike,
  WorkflowRegistration,
} from "../register/request";
import type { RegisterResult } from "../register/types";

/** The API when `STRAIT_API_URL` is not set. */
const DEFAULT_API_URL = "https://api.strait.dev";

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
  /** `STRAIT_API_KEY`: the API key of the project. */
  readonly apiKey: string | undefined;
  /** `STRAIT_API_URL`, or its older name `STRAIT_BASE_URL`. Default: `https://api.strait.dev`. */
  readonly apiUrl: string;
  /** `STRAIT_CODE_VERSION`: the code version of this deploy, when the host sets it. */
  readonly codeVersion: string | undefined;
  /** `STRAIT_SIGNING_SECRET`: the secret Strait signs the calls of the handler with. */
  readonly signingSecret: string | undefined;
  /** `STRAIT_TIMEOUT_MS`: the timeout of one API request. */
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
      return yield* StraitEnvConfig;
    }).pipe(
      Effect.map(
        (read): StraitEnv => ({
          apiUrl: Option.getOrElse(
            Option.orElse(read.apiUrl, () => read.baseUrl),
            () => DEFAULT_API_URL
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

/**
 * Makes a client from the environment: `STRAIT_API_URL` (or `STRAIT_BASE_URL`, default `https://api.strait.dev`),
 * `STRAIT_API_KEY` and `STRAIT_TIMEOUT_MS`. With no key it throws a `StraitError` of code `strait.invalid_config`.
 *
 * @example
 * ```ts
 * import { createClientFromEnv } from "@strait/ts/node";
 *
 * const client = createClientFromEnv();
 * const runs = await client.runs.list();
 * ```
 */
export const createClientFromEnv = (
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly fetch?: FetchLike | undefined;
  } = {}
): StraitClient => {
  const env = readStraitEnv(options.env);
  if (env.apiKey === undefined) {
    throw straitError(
      "strait.invalid_config",
      "STRAIT_API_KEY is not set. Set it to an API key of the project; strait dev sets it for you",
      { field: "STRAIT_API_KEY" }
    );
  }
  return createClient({
    baseUrl: env.apiUrl,
    apiKey: env.apiKey,
    fetch: options.fetch,
    ...(env.timeoutMs === undefined ? {} : { timeoutMs: env.timeoutMs }),
  });
};

/**
 * Options of {@link registerFromEnv}.
 *
 * @example
 * ```ts
 * import type { RegisterFromEnvOptions } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * const options: RegisterFromEnvOptions = { url: "http://localhost:3000/api/strait", jobs };
 * ```
 */
export interface RegisterFromEnvOptions {
  /**
   * The code version. Default: the one `serve()` reports, by the rule of `resolveCodeVersion()`:
   * `STRAIT_CODE_VERSION`, else the host's git commit, else the hash of these definitions.
   */
  readonly codeVersion?: string | undefined;
  /** The variables to read. Default: the environment of the process. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly environmentId?: EnvironmentId | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly jobs?: readonly RegisteredJobLike[] | undefined;
  /** The URL Strait reaches the `serve()` handler at, such as the tunnel `strait dev` opens. */
  readonly url: string;
  readonly workflows?: readonly WorkflowRegistration[] | undefined;
}

/**
 * Registers a `serve()` handler with the settings of the environment, for dev: the client of
 * {@link createClientFromEnv}, `STRAIT_SIGNING_SECRET` as the signing secret, and the code version `serve()` reports
 * (`STRAIT_CODE_VERSION`, the host's git commit or the hash of the definitions). Call it when the dev server starts: a reload runs the module again, which
 * registers again, and the same definitions answer `unchanged`.
 *
 * @example
 * ```ts
 * import { registerFromEnv } from "@strait/ts/node";
 * import { jobs } from "./jobs";
 *
 * if (process.env.NODE_ENV === "development") {
 *   await registerFromEnv({ url: "http://localhost:3000/api/strait", jobs });
 * }
 * ```
 */
export const registerFromEnv = (
  options: RegisterFromEnvOptions
): Promise<RegisterResult> =>
  Promise.resolve(options).then((given) => {
    const env = readStraitEnv(given.env);
    const client = createClientFromEnv({ env: given.env, fetch: given.fetch });
    const workflows = given.workflows ?? [];
    const codeVersion =
      workflows.length === 0
        ? Promise.resolve(given.codeVersion)
        : resolveCodeVersion({
            codeVersion: given.codeVersion,
            env: given.env,
            jobs: given.jobs,
            workflows,
          });
    return codeVersion.then((version) =>
      register(client, {
        url: given.url,
        jobs: given.jobs,
        workflows,
        codeVersion: version,
        signingSecret: env.signingSecret,
        environmentId: given.environmentId,
      })
    );
  });
