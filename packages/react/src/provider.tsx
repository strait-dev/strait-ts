import { type ReactNode, useMemo } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { StraitClient } from "@strait/ts";

import { StraitContext } from "./context";

/**
 * Props for the {@link StraitProvider} component.
 */
export type StraitProviderProps = {
  /** The Strait SDK client instance to make available to all hooks. */
  readonly client: StraitClient;
  /**
   * Optional pre-configured TanStack QueryClient.
   * When omitted, a default QueryClient is created internally.
   */
  readonly queryClient?: QueryClient;
  readonly children: ReactNode;
};

/**
 * Provides a Strait SDK client and TanStack Query context to all child
 * components.
 *
 * Wraps children in both `QueryClientProvider` and the Strait context.
 * If you already have a `QueryClientProvider` in your tree, pass your
 * existing `queryClient` to avoid nesting.
 *
 * @example
 * ```tsx
 * import { createClient } from "@strait/ts";
 * import { StraitProvider } from "@strait/react";
 *
 * const client = createClient({
 *   baseUrl: "https://api.strait.dev",
 *   auth: { type: "bearer", token: "..." },
 * });
 *
 * function App() {
 *   return (
 *     <StraitProvider client={client}>
 *       <Dashboard />
 *     </StraitProvider>
 *   );
 * }
 * ```
 */
export const StraitProvider = ({
  client,
  queryClient,
  children,
}: StraitProviderProps) => {
  const resolvedQC = useMemo(
    () => queryClient ?? new QueryClient(),
    [queryClient],
  );

  return (
    <QueryClientProvider client={resolvedQC}>
      <StraitContext.Provider value={client}>{children}</StraitContext.Provider>
    </QueryClientProvider>
  );
};
