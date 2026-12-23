import type { Api, RunId, StraitError } from "@strait/ts";
import type { UseMutationResult } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { calling } from "../errors";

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
export const useCancelRun = (): UseMutationResult<
  Api.RunControlAnswer,
  StraitError,
  string
> => {
  const client = useStraitClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (runId: string) =>
      calling(() => client.runs.cancel({ path: { run_id: runId as RunId } })),
    onSuccess: (_data, runId) => {
      queryClient.invalidateQueries({ queryKey: ["strait", "run", runId] });
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });
};
