import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";

/**
 * Options for {@link useJobs}.
 */
export type UseJobsOptions = {
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly enabled?: boolean;
};

/**
 * Fetches the list of jobs using TanStack Query.
 *
 * @param options - Optional query parameters and enabled flag.
 * @returns TanStack Query result with jobs data.
 *
 * @example
 * ```tsx
 * function JobList({ projectId }: { projectId: string }) {
 *   const { data, isLoading } = useJobs({ query: { project_id: projectId } });
 *   if (isLoading) return <div>Loading...</div>;
 *   return <ul>{(data as any[])?.map(j => <li key={j.id}>{j.name}</li>)}</ul>;
 * }
 * ```
 */
export const useJobs = (options?: UseJobsOptions) => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "jobs", options?.query],
    queryFn: () =>
      client.operationsPromise.getV1Jobs({ query: options?.query }),
    enabled: options?.enabled,
  });
};
