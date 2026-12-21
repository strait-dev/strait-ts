import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { RunId } from "@strait/ts";

import { useStraitClient } from "../context";

/**
 * Mutation hook that cancels a run (`POST /v2/runs/{run_id}/cancel`).
 *
 * Automatically invalidates the run and runs query caches on success.
 *
 * @returns TanStack Mutation result with typed `mutate` function.
 *
 * @example
 * ```tsx
 * function CancelButton({ runId }: { runId: string }) {
 *   const { mutate: cancel, isPending } = useCancelRun();
 *   return (
 *     <button onClick={() => cancel(runId)} disabled={isPending}>
 *       {isPending ? "Cancelling..." : "Cancel Run"}
 *     </button>
 *   );
 * }
 * ```
 */
export const useCancelRun = () => {
  const client = useStraitClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (runId: string) =>
      client.runs.cancel({ path: { run_id: runId as RunId } }),
    onSuccess: (_data, runId) => {
      queryClient.invalidateQueries({ queryKey: ["strait", "run", runId] });
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });
};
