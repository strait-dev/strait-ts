import { useStraitClient } from "../context";
import { type UseAsyncResult, useAsync } from "./use-async";

/**
 * Options for {@link useJobs}.
 */
export type UseJobsOptions = {
  readonly query?: Readonly<Record<string, string | undefined>>;
};

/**
 * Fetches the list of jobs with SWR-style caching.
 *
 * @param options - Optional query parameters for filtering.
 * @returns The jobs data, loading state, error, and a mutate function.
 *
 * @example
 * ```tsx
 * function JobList({ projectId }: { projectId: string }) {
 *   const { data: jobs, isLoading } = useJobs({
 *     query: { project_id: projectId },
 *   });
 *   if (isLoading) return <div>Loading...</div>;
 *   return <ul>{(jobs as any[])?.map(j => <li key={j.id}>{j.name}</li>)}</ul>;
 * }
 * ```
 */
export const useJobs = (options?: UseJobsOptions): UseAsyncResult<unknown> => {
  const client = useStraitClient();
  const queryKey = JSON.stringify(options?.query ?? {});

  return useAsync(
    () =>
      client.operationsPromise.getV1Jobs({
        query: options?.query,
      }),
    [queryKey],
  );
};
