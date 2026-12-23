import type { Api, StraitError } from "@strait/ts";
import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { calling } from "../errors";

/**
 * Options for {@link useRuns}: the query of `GET /v2/runs` (such as `status`, `kind`, `target_id`, `limit`,
 * `cursor`) and whether to fetch.
 */
export type UseRunsOptions = {
  readonly query?: Api.Operations["list-runs"]["input"]["query"];
  readonly enabled?: boolean;
};

/**
 * Fetches one page of runs with TanStack Query. The data is the v2 page envelope: `data` (the runs), `has_more` and
 * `next_cursor`, which you pass back as `query.cursor` for the next page.
 *
 * @param options - The query of the list and whether to fetch.
 * @returns TanStack Query result with the page of runs.
 *
 * @example
 * ```tsx
 * function FailedRuns({ jobId }: { jobId: string }) {
 *   const { data: page } = useRuns({ query: { target_id: jobId, status: "failed" } });
 *   return <ul>{page?.data?.map((run) => <li key={run.id}>{run.status}</li>)}</ul>;
 * }
 * ```
 */
export const useRuns = (
  options?: UseRunsOptions
): UseQueryResult<Api.PageRunSummary, StraitError> => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "runs", options?.query],
    queryFn: () => calling(() => client.runs.list({ query: options?.query })),
    enabled: options?.enabled,
  });
};
