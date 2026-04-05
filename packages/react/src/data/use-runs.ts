import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";

/**
 * Options for {@link useRuns}.
 */
export type UseRunsOptions = {
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly enabled?: boolean;
};

/**
 * Fetches a list of runs using TanStack Query.
 *
 * @param options - Optional query parameters and enabled flag.
 * @returns TanStack Query result with runs data.
 *
 * @example
 * ```tsx
 * function FailedRuns({ jobSlug }: { jobSlug: string }) {
 *   const { data } = useRuns({ query: { job_slug: jobSlug, status: "failed" } });
 *   return <ul>{(data as any[])?.map(r => <li key={r.id}>{r.status}</li>)}</ul>;
 * }
 * ```
 */
export const useRuns = (options?: UseRunsOptions) => {
  const client = useStraitClient();
  return useQuery({
    queryKey: ["strait", "runs", options?.query],
    queryFn: () =>
      client.operationsPromise.getV1Runs({ query: options?.query }),
    enabled: options?.enabled,
  });
};
