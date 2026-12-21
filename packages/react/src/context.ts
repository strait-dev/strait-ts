import { createContext, useContext } from "react";

import type { StraitClient } from "@strait/ts";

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

/** The stream settings of the nearest {@link StraitProvider}, or `undefined` when it has none. */
export const useStraitStreams = (): StraitStreams | undefined =>
  useStraitContext().streams;

const TRAILING_SLASH = /\/+$/u;

/** The URL of a `/v2/...` stream path, or `null` without stream settings or without an id. */
export const streamUrl = (
  streams: StraitStreams | undefined,
  path: string | null
): string | null =>
  streams === undefined || path === null
    ? null
    : `${streams.baseUrl.replace(TRAILING_SLASH, "")}${path}`;
