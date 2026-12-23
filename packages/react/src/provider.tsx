import type { StraitClient } from "@strait/ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useMemo } from "react";
// Built into this package, so an option reads as one of the client.
import { renamedOption } from "../../../src/renamed";
import type { StraitStreams } from "./context";
import { StraitContext } from "./context";
import { hookError } from "./errors";

/**
 * Props for the {@link StraitProvider} component.
 */
export type StraitProviderProps = {
  /** The Strait client, from `createClient` of `@strait/ts`, that every hook calls. */
  readonly client: StraitClient;
  /**
   * Where `useLLMStream` and `useRunLogs` open their SSE streams. Left out, those two hooks stay idle; the other
   * hooks only need `client`.
   */
  readonly streams?: StraitStreams;
  /**
   * Optional pre-configured TanStack QueryClient.
   * When omitted, a default QueryClient is created internally.
   */
  readonly queryClient?: QueryClient;
  readonly children: ReactNode;
};

/**
 * Provides a Strait client and TanStack Query context to all child components, for the hooks that read any run of a
 * project, such as those of a dashboard for your team. The pages of your users need {@link createHooks} instead: its
 * route checks each run, and this client can ask for everything your proxy lets through.
 *
 * Wraps children in both `QueryClientProvider` and the Strait context. If you already have a `QueryClientProvider`
 * in your tree, pass your existing `queryClient` to avoid nesting.
 *
 * @example
 * ```tsx
 * import { createClient } from "@strait/ts";
 * import { StraitProvider } from "@strait/react";
 *
 * // Never put a Strait API key in browser code. `apiUrl` is a proxy of your app that checks that the user may see the
 * // whole project, and forwards the request with the API key, which stays on your server.
 * // `createClient` refuses the `apiKey` option in a browser.
 * declare const sessionToken: string;
 * const apiUrl = "https://app.example.com/api/strait";
 * const headers = { authorization: `Bearer ${sessionToken}` };
 * const client = createClient({ apiUrl, headers });
 *
 * function App() {
 *   return (
 *     <StraitProvider client={client} streams={{ url: apiUrl, headers }}>
 *       <Dashboard />
 *     </StraitProvider>
 *   );
 * }
 * ```
 */
export const StraitProvider = ({
  client,
  streams,
  queryClient,
  children,
}: StraitProviderProps) => {
  const renamed = renamedOption("streams", streams, "StraitProvider streams");
  if (renamed !== undefined) {
    throw hookError(
      "strait.invalid_config",
      `${renamed.what}. ${renamed.fix}`,
      { field: `streams.${renamed.old}` }
    );
  }
  const resolvedQC = useMemo(
    () => queryClient ?? new QueryClient(),
    [queryClient]
  );
  const value = useMemo(() => ({ client, streams }), [client, streams]);

  return (
    <QueryClientProvider client={resolvedQC}>
      <StraitContext.Provider value={value}>{children}</StraitContext.Provider>
    </QueryClientProvider>
  );
};
