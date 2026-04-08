import { createContext, useContext } from "react";

import type { StraitClient } from "@strait/ts";

/**
 * React context carrying the Strait SDK client instance.
 *
 * Use {@link StraitProvider} to provide the client and
 * {@link useStraitClient} to consume it.
 */
export const StraitContext = createContext<StraitClient | null>(null);

/**
 * Returns the Strait SDK client from the nearest {@link StraitProvider}.
 *
 * @throws {Error} If called outside a `StraitProvider`.
 */
export const useStraitClient = (): StraitClient => {
  const client = useContext(StraitContext);
  if (!client) {
    throw new Error(
      "useStraitClient must be used within a <StraitProvider>. " +
        "Wrap your component tree with <StraitProvider client={client}>.",
    );
  }
  return client;
};
