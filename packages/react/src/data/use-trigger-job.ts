import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useStraitClient } from "../context";

/**
 * Input for the trigger mutation.
 */
export type TriggerJobInput = {
  readonly jobId: string;
  readonly payload?: unknown;
  readonly idempotencyKey?: string;
};

/**
 * Mutation hook that triggers a job run.
 *
 * Automatically invalidates the runs query cache on success.
 *
 * @returns TanStack Mutation result with typed `mutate` function.
 *
 * @example
 * ```tsx
 * function TriggerButton({ jobId }: { jobId: string }) {
 *   const { mutate: trigger, isPending } = useTriggerJob();
 *   return (
 *     <button
 *       onClick={() => trigger({ jobId, payload: { sku: "ABC" } })}
 *       disabled={isPending}
 *     >
 *       {isPending ? "Triggering..." : "Trigger Job"}
 *     </button>
 *   );
 * }
 * ```
 */
export const useTriggerJob = () => {
  const client = useStraitClient();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: TriggerJobInput) =>
      client.operationsPromise.postV1JobsByJobIDTrigger({
        pathParams: { jobID: input.jobId },
        body: {
          payload: input.payload,
          ...(input.idempotencyKey
            ? { idempotency_key: input.idempotencyKey }
            : {}),
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });
};
