import type { ReactNode } from "react";

import type { StraitClient } from "@strait/ts";

import { StraitContext } from "./context";

/**
 * Props for the {@link StraitProvider} component.
 */
export type StraitProviderProps = {
  /** The Strait SDK client instance to make available to all hooks. */
  readonly client: StraitClient;
  readonly children: ReactNode;
};

/**
 * Provides a Strait SDK client to all child components via React context.
 *
 * Works with React 18+ (uses `Context.Provider` pattern).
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
export const StraitProvider = ({ client, children }: StraitProviderProps) => (
  <StraitContext.Provider value={client}>{children}</StraitContext.Provider>
);
