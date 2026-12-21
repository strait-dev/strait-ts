import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useMemo } from "react";

import type { StraitClient } from "@strait/ts";
import type { StraitStreams } from "./context";
import { StraitContext } from "./context";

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
 * Provides a Strait client and TanStack Query context to all child components.
 *
 * Wraps children in both `QueryClientProvider` and the Strait context. If you already have a `QueryClientProvider`
 * in your tree, pass your existing `queryClient` to avoid nesting.
 *
 * @example
 * ```tsx
 * import { createClient } from "@strait/ts";
 * import { StraitProvider } from "@strait/react";
 *
 * // Never put a Strait API key in browser code. `baseUrl` is a route of your app that checks the user's session and
 * // forwards the request to Strait with the API key, which stays on your server. The browser sends only its session.
 * declare const sessionToken: string;
 * const client = createClient({ baseUrl: "https://app.example.com/api/strait", apiKey: sessionToken });
 *
 * function App() {
 *   return (
 *     <StraitProvider client={client} streams={{ baseUrl: "https://app.example.com/api/strait" }}>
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
