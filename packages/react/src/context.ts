import type { StraitClient, StraitError } from "@strait/ts";
import { createContext, useContext, useMemo } from "react";

// Built into this package, so the client and the hooks refuse the same ids.
import { pathProblem } from "../../../src/client/path-value";
import { hookError } from "./errors";

/**
 * Where the stream hooks that read an SSE path of the API directly (`useLLMStream`, `useRunLogs`) open it: the URL
 * of the Strait API, or of your own route that adds the key, and the headers to send.
 *
 * @example
 * ```ts
 * import type { StraitStreams } from "@strait/react";
 *
 * // A route of your app that forwards /v2/runs/... to Strait with the API key, so the browser never holds it.
 * const streams: StraitStreams = { baseUrl: "/api/strait-proxy" };
 * ```
 */
export type StraitStreams = {
  /** The URL the `/v2/...` stream paths are appended to. */
  readonly baseUrl: string;
  /** Headers sent with each stream request, such as a session token your proxy checks. */
  readonly headers?: Readonly<Record<string, string>>;
};

/** What {@link StraitProvider} gives its hooks. */
export type StraitContextValue = {
  readonly client: StraitClient;
  readonly streams: StraitStreams | undefined;
};

/**
 * React context carrying the Strait client and the stream settings.
 *
 * Use {@link StraitProvider} to provide them and {@link useStraitClient} to read the client.
 */
export const StraitContext = createContext<StraitContextValue | null>(null);

const useStraitContext = (): StraitContextValue => {
  const value = useContext(StraitContext);
  if (value === null) {
    throw new Error(
      "useStraitClient must be used within a <StraitProvider>. " +
        "Wrap your component tree with <StraitProvider client={client}>."
    );
  }
  return value;
};

/**
 * Returns the Strait client from the nearest {@link StraitProvider}.
 *
 * @throws {Error} If called outside a `StraitProvider`.
 *
 * @example
 * ```tsx
 * function Refresh() {
 *   const client = useStraitClient();
 *   return <button onClick={() => void client.runs.list()}>Refresh</button>;
 * }
 * ```
 */
export const useStraitClient = (): StraitClient => useStraitContext().client;

const TRAILING_SLASH = /\/+$/u;

/** Where a stream hook reads a run, or why it cannot. */
export type RunStream = {
  /** The error of a run id that cannot go into a URL; nothing is sent then. */
  readonly error: StraitError | null;
  readonly headers: Readonly<Record<string, string>> | undefined;
  /** `null` without stream settings, and with an error. */
  readonly url: string | null;
};

/** The stream `/v2/runs/{run_id}/<name>` of a run, by the stream settings of the nearest {@link StraitProvider}. */
export const useRunStream = (
  runId: string,
  name: "chunk-stream" | "log-stream"
): RunStream => {
  const { streams } = useStraitContext();
  const baseUrl = streams?.baseUrl;
  const headers = streams?.headers;
  return useMemo(() => {
    if (baseUrl === undefined) {
      return { url: null, headers, error: null };
    }
    const problem = pathProblem(runId);
    if (problem !== undefined) {
      const error = hookError(
        "strait.invalid_input",
        `The ${name} of a run needs runId, which ${problem}`,
        { field: "runId" }
      );
      return { url: null, headers, error };
    }
    const base = baseUrl.replace(TRAILING_SLASH, "");
    const url = `${base}/v2/runs/${encodeURIComponent(runId)}/${name}`;
    return { url, headers, error: null };
  }, [baseUrl, headers, name, runId]);
};
