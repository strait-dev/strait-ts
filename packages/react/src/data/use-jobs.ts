import type { Api, StraitError } from "@strait/ts";
import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { calling } from "../errors";

/**
 * Options for {@link useJobs}: the query of `GET /v2/jobs` (`slug`, `job_group_id`, `tag_key`, `tag_value`, `limit`,
 * `cursor`) and whether to fetch.
 */
export type UseJobsOptions = {
  readonly query?: Api.Operations["list-jobs"]["input"]["query"];
  readonly enabled?: boolean;
};

/**
 * Fetches one page of jobs with TanStack Query. The data is the v2 page envelope: `data` (the jobs), `has_more` and
 * `next_cursor`, which you pass back as `query.cursor` for the next page.
 *
 * @param options - The query of the list and whether to fetch.
 * @returns TanStack Query result with the page of jobs.
 *
 * @example
 * ```tsx
 * function JobList() {
 *   const { data: page, isLoading } = useJobs({ query: { limit: "50" } });
 *   if (isLoading) return <div>Loading...</div>;
 *   return <ul>{page?.data?.map((job) => <li key={job.id}>{job.slug}</li>)}</ul>;
 * }
 * ```
 */
export const useJobs = (
  options?: UseJobsOptions
): UseQueryResult<Api.PageJob, StraitError> => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "jobs", options?.query],
    queryFn: () => calling(() => client.jobs.list({ query: options?.query })),
    enabled: options?.enabled,
  });
};
