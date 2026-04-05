import { useStraitClient } from "../context";
import { type UseAsyncResult, useAsync } from "./use-async";

/**
 * Fetches a single run by ID with SWR-style caching.
 *
 * @param runId - The run identifier to fetch.
 * @returns The run data, loading state, error, and a mutate function.
 *
 * @example
 * ```tsx
 * function RunStatus({ runId }: { runId: string }) {
 *   const { data: run, isLoading } = useRun(runId);
 *   if (isLoading) return <div>Loading...</div>;
 *   return <div>Status: {run?.status}</div>;
 * }
 * ```
 */
export const useRun = (runId: string): UseAsyncResult<unknown> => {
  const client = useStraitClient();
  return useAsync(
    () =>
      client.operationsPromise.getV1RunsByRunID({
        pathParams: { runID: runId },
      }),
    [runId],
  );
};
