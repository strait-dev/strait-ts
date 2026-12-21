import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { JobId } from "@strait/ts";

import { useStraitClient } from "../context";

/**
 * Input for the trigger mutation.
 */
export type TriggerJobInput = {
  /** The job id (`job_...`). */
  readonly jobId: string;
  /** The input of the run. */
  readonly payload?: unknown;
  /** Sent as `Idempotency-Key`: the same key triggers one run. Left out, the client makes one per call. */
  readonly idempotencyKey?: string;
};

/**
 * Mutation hook that triggers a job run (`POST /v2/jobs/{job_id}/trigger`). Its data is the answer of the trigger,
 * with the run id in `id`.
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
      client.jobs.trigger({
        path: { job_id: input.jobId as JobId },
        body: { payload: input.payload },
        ...(input.idempotencyKey === undefined
          ? {}
          : { headers: { "Idempotency-Key": input.idempotencyKey } }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });
};
