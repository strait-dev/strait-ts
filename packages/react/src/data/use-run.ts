import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";

/**
 * Fetches a single run by ID using TanStack Query.
 *
 * @param runId - The run identifier.
 * @param options - Optional TanStack Query configuration.
 * @returns TanStack Query result with run data.
 *
 * @example
 * ```tsx
 * function RunDetail({ runId }: { runId: string }) {
 *   const { data: run, isLoading } = useRun(runId);
 *   if (isLoading) return <div>Loading...</div>;
 *   return <pre>{JSON.stringify(run, null, 2)}</pre>;
 * }
 * ```
 */
export const useRun = (runId: string, options?: { readonly enabled?: boolean }) => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "run", runId],
    queryFn: () =>
      client.operationsPromise.getV1RunsByRunID({
        pathParams: { runID: runId },
      }),
    enabled: options?.enabled,
  });
};
