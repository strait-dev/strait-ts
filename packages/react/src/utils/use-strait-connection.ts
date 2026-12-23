import type { StraitError } from "@strait/ts";
import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { calling } from "../errors";

/**
 * Result from {@link useStraitConnection}.
 */
export type UseStraitConnectionResult = {
  readonly isConnected: boolean;
  readonly error: StraitError | null;
};

/** Options for {@link useStraitConnection}. */
export type UseStraitConnectionOptions = {
  /** How often to check, in milliseconds. Default: 30000. */
  readonly intervalMs?: number;
};

/**
 * Checks that the Strait API answers, with `GET /health` through the client, again every `intervalMs`. Useful for
 * a connection indicator in dashboards.
 *
 * @returns Whether the last check succeeded, and its error.
 *
 * @example
 * ```tsx
 * function ConnectionIndicator() {
 *   const { isConnected } = useStraitConnection();
 *   return <span>{isConnected ? "Connected" : "Disconnected"}</span>;
 * }
 * ```
 */
export const useStraitConnection = (
  options?: UseStraitConnectionOptions
): UseStraitConnectionResult => {
  const client = useStraitClient();
  const query = useQuery<unknown, StraitError>({
    queryKey: ["strait", "health"],
    queryFn: () => calling(() => client.health.check()),
    refetchInterval: options?.intervalMs ?? 30_000,
    retry: false,
  });
  return { isConnected: query.isSuccess, error: query.error };
};
