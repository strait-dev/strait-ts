import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  CreateClientOptions,
  FetchLike,
  StraitClient,
} from "../client/promise";
import { createClient } from "../client/promise";

const defaultConfigCandidate = "strait.json" as const;

/**
 * Options used by config-file discovery and loading helpers.
 *
 * @example
 * ```ts
 * import { loadStraitConfig, type StraitConfigFileOptions } from "@strait/ts/node";
 *
 * const options: StraitConfigFileOptions = { cwd: "apps/api", envOverrides: false };
 * const config = await loadStraitConfig(options);
 * ```
 */
export type StraitConfigFileOptions = {
  /** Working directory where discovery begins. Defaults to `process.cwd()`. */
  readonly cwd?: string | undefined;
  /** Explicit config file path. Overrides candidate discovery. */
  readonly configPath?: string | undefined;
  /**
   * Whether to apply environment variable overrides on top of the config file.
   *
   * When `true` (default), `STRAIT_API_URL` (or `STRAIT_BASE_URL`) and `STRAIT_TIMEOUT_MS` override the file.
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
 *
 * @example
 * ```ts
 * import { findStraitConfigFile } from "@strait/ts/node";
 *
 * const path = await findStraitConfigFile({ cwd: process.cwd() });
 * if (path === undefined) {
 *   console.log("no strait.json here");
 * }
 * ```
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

/**
 * The base URL of the API from the environment: `STRAIT_API_URL`, or its older name `STRAIT_BASE_URL`.
 */
const envBaseUrl = (): string | undefined =>
  process.env.STRAIT_API_URL ?? process.env.STRAIT_BASE_URL;

const envTimeoutMs = (): number | undefined => {
  const parsed = Number(process.env.STRAIT_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * Reads the client options from `strait.json` (`sdk.base_url`, `sdk.timeout_ms`) and the environment
 * (`STRAIT_API_URL` or `STRAIT_BASE_URL`, `STRAIT_API_KEY`, `STRAIT_TIMEOUT_MS`). The key only ever comes from the
 * environment.
 *
 * @example
 * ```ts
 * import { loadStraitConfig } from "@strait/ts/node";
 *
 * const options = await loadStraitConfig({ cwd: process.cwd() });
 * ```
 */
export const loadStraitConfig = async (
  options?: StraitConfigFileOptions
): Promise<CreateClientOptions> => {
  const configPath = await findStraitConfigFile(options);
  if (!configPath) {
    throw new Error(
      `No strait.json found in ${options?.cwd ?? process.cwd()}. Run 'strait init' to create one.`
    );
  }
  const json: unknown = JSON.parse(await readFile(configPath, "utf-8"));
  const sdk =
    typeof json === "object" &&
    json !== null &&
    "sdk" in json &&
    typeof json.sdk === "object" &&
    json.sdk !== null
      ? (json.sdk as Readonly<Record<string, unknown>>)
      : {};
  const useEnv = options?.envOverrides !== false;
  const baseUrl = (useEnv ? envBaseUrl() : undefined) ?? sdk.base_url;
  const timeoutMs = (useEnv ? envTimeoutMs() : undefined) ?? sdk.timeout_ms;
  return {
    baseUrl: typeof baseUrl === "string" ? baseUrl : "",
    apiKey: process.env.STRAIT_API_KEY ?? "",
    ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
  };
};

/**
 * Makes a client from `strait.json` and the environment.
 *
 * @example
 * ```ts
 * import { createClientFromConfigFile } from "@strait/ts/node";
 *
 * const client = await createClientFromConfigFile();
 * ```
 */
export const createClientFromConfigFile = async (
  options?: StraitConfigFileOptions & { readonly fetch?: FetchLike | undefined }
): Promise<StraitClient> =>
  createClient({ ...(await loadStraitConfig(options)), fetch: options?.fetch });

/**
 * Makes a client from the environment: `STRAIT_API_URL` (or `STRAIT_BASE_URL`), `STRAIT_API_KEY` and
 * `STRAIT_TIMEOUT_MS`.
 *
 * @example
 * ```ts
 * import { createClientFromEnv } from "@strait/ts/node";
 *
 * const client = createClientFromEnv();
 * ```
 */
export const createClientFromEnv = (options?: {
  readonly fetch?: FetchLike | undefined;
}): StraitClient => {
  const baseUrl = envBaseUrl();
  const apiKey = process.env.STRAIT_API_KEY;
  if (!baseUrl) {
    throw new Error("Set STRAIT_API_URL to the base URL of the Strait API");
  }
  if (!apiKey) {
    throw new Error("Set STRAIT_API_KEY to an API key of the project");
  }
  const timeoutMs = envTimeoutMs();
  return createClient({
    baseUrl,
    apiKey,
    fetch: options?.fetch,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
};
