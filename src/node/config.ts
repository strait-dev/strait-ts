import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Logger } from "effect";
import { Effect, Schema } from "effect";
import type { StraitClient } from "../client";
import { createClient } from "../client";
import type { StraitClientConfig, StraitClientConfigInput } from "../config";
import { normalizeBaseUrl, StraitClientConfigSchema } from "../config";
import type { FetchLike } from "../runtime";

const defaultConfigCandidate = "strait.json" as const;

/**
 * Options used by config-file discovery and loading helpers.
 */
export type StraitConfigFileOptions = {
  /** Working directory where discovery begins. Defaults to `process.cwd()`. */
  readonly cwd?: string | undefined;
  /** Explicit config file path. Overrides candidate discovery. */
  readonly configPath?: string | undefined;
  /**
   * Whether to apply environment variable overrides on top of the config file.
   *
   * When `true` (default), the following env vars override file-based values:
   * - `STRAIT_BASE_URL` -> `baseUrl`
   * - `STRAIT_API_KEY` -> `auth.token` (with `auth.type` = "bearer")
   * - `STRAIT_AUTH_TYPE` -> `auth.type` ("bearer" | "apiKey" | "runToken")
   * - `STRAIT_TIMEOUT_MS` -> `timeoutMs`
   * - `STRAIT_DEBUG` -> `debug`
   *
   * @default true
   */
  readonly envOverrides?: boolean | undefined;
};

const fileExists = async (path: string): Promise<boolean> => {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Finds the `strait.json` config file in the given working directory.
 *
 * If `configPath` is provided it takes precedence over automatic discovery.
 * Returns `undefined` when no config file is found.
 *
 * @param options - Discovery options.
 * @returns The absolute path to the config file, or `undefined`.
 */
export const findStraitConfigFile = async (
  options?: StraitConfigFileOptions
): Promise<string | undefined> => {
  const cwd = options?.cwd ?? process.cwd();

  if (options?.configPath) {
    const absoluteConfigPath = resolve(cwd, options.configPath);
    return (await fileExists(absoluteConfigPath))
      ? absoluteConfigPath
      : undefined;
  }

  const absolutePath = resolve(cwd, defaultConfigCandidate);
  return (await fileExists(absolutePath)) ? absolutePath : undefined;
};

const decodeConfig = Schema.decodeUnknownEffect(StraitClientConfigSchema);

/**
 * Applies environment variable overrides to a raw config object.
 *
 * Supported env vars:
 * - `STRAIT_BASE_URL` -> `baseUrl`
 * - `STRAIT_API_KEY` -> `auth.token` (with `auth.type` defaulting to "bearer")
 * - `STRAIT_AUTH_TYPE` -> `auth.type`
 * - `STRAIT_TIMEOUT_MS` -> `timeoutMs`
 * - `STRAIT_DEBUG` -> `debug`
 */
const ALLOWED_AUTH_TYPES = ["bearer", "apiKey", "runToken"] as const;
type AuthType = (typeof ALLOWED_AUTH_TYPES)[number];

const assertAuthType = (value: string | undefined): AuthType | undefined => {
  if (value === undefined) {
    return;
  }
  if (!(ALLOWED_AUTH_TYPES as readonly string[]).includes(value)) {
    throw new Error(
      `Invalid STRAIT_AUTH_TYPE: ${JSON.stringify(value)}. Allowed: ${ALLOWED_AUTH_TYPES.join(", ")}`
    );
  }
  return value as AuthType;
};

const applyEnvOverrides = (raw: unknown): unknown => {
  if (typeof raw !== "object" || raw === null) {
    return raw;
  }

  const config = { ...(raw as Record<string, unknown>) };

  const baseUrl = process.env.STRAIT_BASE_URL;
  if (baseUrl) {
    config.baseUrl = baseUrl;
  }

  const apiKey = process.env.STRAIT_API_KEY;
  const authType = assertAuthType(process.env.STRAIT_AUTH_TYPE);
  if (apiKey) {
    config.auth = {
      type: authType ?? "bearer",
      token: apiKey,
    };
  } else if (
    authType &&
    typeof config.auth === "object" &&
    config.auth !== null
  ) {
    config.auth = {
      ...(config.auth as Record<string, unknown>),
      type: authType,
    };
  }

  const timeoutMs = process.env.STRAIT_TIMEOUT_MS;
  if (timeoutMs) {
    const parsed = Number(timeoutMs);
    if (Number.isFinite(parsed) && parsed > 0) {
      config.timeoutMs = parsed;
    }
  }

  const debug = process.env.STRAIT_DEBUG;
  if (debug) {
    config.debug = debug === "1" || debug.toLowerCase() === "true";
  }

  return config;
};

/**
 * Maps the `sdk` section of a `strait.json` file to the
 * {@link StraitClientConfigInput} shape expected by {@link createClient}.
 */
const mapJsonConfigToClientInput = (json: Record<string, unknown>): unknown => {
  const sdk =
    typeof json.sdk === "object" && json.sdk !== null
      ? (json.sdk as Record<string, unknown>)
      : {};

  const baseUrl = (sdk.base_url as string | undefined) ?? "";
  const authType = (sdk.auth_type as string | undefined) ?? "apiKey";
  const timeoutMs = sdk.timeout_ms as number | undefined;
  const debug = sdk.debug as boolean | undefined;

  // Token always comes from env var -- never from the file
  const token = process.env.STRAIT_API_KEY ?? "";

  return {
    baseUrl,
    auth: { type: authType, token },
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(debug === undefined ? {} : { debug }),
  };
};

/**
 * Loads and validates a `strait.json` configuration file.
 *
 * Discovery order:
 * 1. If `configPath` is set, use that file directly.
 * 2. Otherwise look for `strait.json` in `cwd` (defaults to `process.cwd()`).
 *
 * After loading, environment variable overrides are applied (unless
 * `envOverrides: false`), and the result is validated against
 * {@link StraitClientConfigSchema}.
 *
 * @param options - Discovery and override options.
 * @returns The validated and normalized client configuration.
 * @throws {Error} When no config file is found or validation fails.
 */
export const loadStraitConfig = async (
  options?: StraitConfigFileOptions
): Promise<StraitClientConfig> => {
  const configPath = await findStraitConfigFile(options);
  if (!configPath) {
    throw new Error(
      `No strait.json found in ${options?.cwd ?? process.cwd()}. Run 'strait init' to create one.`
    );
  }

  const content = await readFile(configPath, "utf-8");
  const json = JSON.parse(content) as Record<string, unknown>;
  const rawConfig = mapJsonConfigToClientInput(json);

  const shouldApplyEnv = options?.envOverrides !== false;
  const finalConfig = shouldApplyEnv ? applyEnvOverrides(rawConfig) : rawConfig;

  try {
    const decoded = await Effect.runPromise(decodeConfig(finalConfig));
    return {
      ...decoded,
      baseUrl: normalizeBaseUrl(decoded.baseUrl),
    };
  } catch (error) {
    throw new Error(`Invalid Strait config in '${configPath}'.`, {
      cause: error,
    });
  }
};

/**
 * Creates a fully bound SDK client from `strait.json` discovery and loading.
 *
 * @param options - Config discovery options plus optional custom `fetch`.
 * @returns A fully-bound {@link StraitClient}.
 *
 * @example
 * ```ts
 * const client = await createClientFromConfigFile();
 * const jobs = await client.listJobs({ query: { project_id: "proj_1" } });
 * ```
 */
export const createClientFromConfigFile = async (
  options?: StraitConfigFileOptions & {
    readonly fetch?: FetchLike | undefined;
    readonly logger?: Logger.Logger<unknown, unknown> | undefined;
  }
): Promise<StraitClient> => {
  const config = await loadStraitConfig(options);
  return createClient(config, {
    fetch: options?.fetch,
    logger: options?.logger,
  });
};

/**
 * Creates a fully bound SDK client from environment variables only.
 *
 * Requires at minimum `STRAIT_BASE_URL` and `STRAIT_API_KEY` to be set.
 * Optionally reads `STRAIT_AUTH_TYPE` (default: "bearer") and
 * `STRAIT_TIMEOUT_MS` / `STRAIT_DEBUG`.
 *
 * @param options - Optional custom `fetch` implementation.
 * @returns A fully-bound {@link StraitClient}.
 *
 * @example
 * ```ts
 * // With STRAIT_BASE_URL and STRAIT_API_KEY set:
 * const client = createClientFromEnv();
 * ```
 */
export const createClientFromEnv = (options?: {
  readonly fetch?: FetchLike | undefined;
  readonly logger?: Logger.Logger<unknown, unknown> | undefined;
}): StraitClient => {
  const baseUrl = process.env.STRAIT_BASE_URL;
  const apiKey = process.env.STRAIT_API_KEY;

  if (!baseUrl) {
    throw new Error("STRAIT_BASE_URL environment variable is required");
  }
  if (!apiKey) {
    throw new Error("STRAIT_API_KEY environment variable is required");
  }

  const authType = assertAuthType(process.env.STRAIT_AUTH_TYPE) ?? "bearer";

  const timeoutMs = process.env.STRAIT_TIMEOUT_MS
    ? Number(process.env.STRAIT_TIMEOUT_MS)
    : undefined;
  const debug = process.env.STRAIT_DEBUG;

  return createClient(
    {
      baseUrl,
      auth: { type: authType, token: apiKey },
      ...(timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? { timeoutMs }
        : {}),
      ...(debug === undefined
        ? {}
        : { debug: debug === "1" || debug.toLowerCase() === "true" }),
    },
    { fetch: options?.fetch, logger: options?.logger }
  );
};
