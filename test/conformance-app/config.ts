/**
 * The configuration of the conformance app, read only from the environment. Every variable is in the README.
 */

/** The two code versions of the app: the same workflow slugs, with one change behind `step.patched`. */
export type CodeVersion = "v1" | "v2";

/** How the app runs its jobs and workflows: a `serve()` handler or a worker. */
export type Mode = "serve" | "worker";

export interface Config {
  readonly apiKey: string | undefined;
  readonly apiUrl: string | undefined;
  readonly codeVersion: CodeVersion;
  /** The name of a run step after whose save the process exits. */
  readonly crashAfter: string | undefined;
  readonly mode: Mode;
  readonly port: number;
  /** The public URL of the `serve()` handler, which `register` sends to Strait. */
  readonly publicUrl: string;
  readonly signingSecret: string | undefined;
  readonly workerAddress: string | undefined;
}

/** The path the `serve()` handler is mounted on. */
export const SERVE_PATH = "/api/strait";

/** The exit code of the process when the crash switch fires. */
export const CRASH_EXIT_CODE = 86;

/** A configuration the app cannot run with: the message says which variable to fix. */
export const configError = (message: string): Error =>
  Object.assign(new Error(message), { name: "ConfigError" });

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value;

/** Reads the configuration from an environment, `process.env` by default. */
export const readConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Config => {
  const mode = nonEmpty(env.STRAIT_CONFORMANCE_MODE) ?? "serve";
  if (mode !== "serve" && mode !== "worker") {
    throw configError(
      `STRAIT_CONFORMANCE_MODE is "${mode}": set it to serve or worker.`
    );
  }
  const codeVersion = nonEmpty(env.STRAIT_CODE_VERSION) ?? "v1";
  if (codeVersion !== "v1" && codeVersion !== "v2") {
    throw configError(
      `STRAIT_CODE_VERSION is "${codeVersion}": the conformance app has the code versions v1 and v2.`
    );
  }
  const portText = nonEmpty(env.PORT) ?? "3000";
  const port = Number(portText);
  if (!(Number.isInteger(port) && port >= 0 && port <= 65_535)) {
    throw configError(
      `PORT is "${portText}": set it to a TCP port, 0 to 65535.`
    );
  }
  return {
    apiKey: nonEmpty(env.STRAIT_API_KEY),
    apiUrl: nonEmpty(env.STRAIT_API_URL),
    crashAfter: nonEmpty(env.STRAIT_CONFORMANCE_CRASH_AFTER),
    codeVersion,
    mode,
    port,
    publicUrl:
      nonEmpty(env.STRAIT_CONFORMANCE_URL) ??
      `http://localhost:${port}${SERVE_PATH}`,
    signingSecret: nonEmpty(env.STRAIT_SIGNING_SECRET),
    workerAddress: nonEmpty(env.STRAIT_WORKER_ADDR),
  };
};
