import type { Api, RunId, StraitError } from "@strait/ts";
import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { calling } from "../errors";

/**
 * Fetches a single run by id (`GET /v2/runs/{run_id}`) with TanStack Query.
 *
 * @param runId - The run id (`run_...`).
 * @param options - Whether to fetch.
 * @returns TanStack Query result with the run.
 *
 * @example
 * ```tsx
 * function RunDetail({ runId }: { runId: string }) {
 *   const { data: run, isLoading } = useRun(runId);
 *   if (isLoading) return <div>Loading...</div>;
 *   return <p>{run?.status}</p>;
 * }
 * ```
 */
export const useRun = (
  runId: string,
  options?: { readonly enabled?: boolean }
): UseQueryResult<Api.Run, StraitError> => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "run", runId],
    queryFn: () =>
      calling(() => client.runs.get({ path: { run_id: runId as RunId } })),
    enabled: options?.enabled,
  });
};
