import type { Api, JobId, RunStreamMessage, StraitError } from "@strait/ts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useStraitClient } from "../context";
import { calling } from "../errors";
import { useRunMessages } from "../sse/use-run-messages";

/**
 * Result from {@link useRealtimeTrigger}.
 */
export type UseRealtimeTriggerResult = {
  /** Triggers the job with this input. */
  readonly trigger: (payload?: unknown) => void;
  /** The id of the run the last trigger started, or `null` before. */
  readonly runId: string | null;
  /** The last message of the run's stream, with its status, and its result or error once it ended. */
  readonly run: RunStreamMessage | null;
  readonly isLoading: boolean;
  readonly isStreaming: boolean;
  readonly error: StraitError | null;
};

/**
 * Triggers a job and follows its run live: `POST /v2/jobs/{job_id}/trigger`, then the run's stream through the
 * client until the run has ended.
 *
 * @param jobId - The job id (`job_...`) to trigger.
 * @returns Trigger function, the run's last message, loading and streaming states.
 *
 * @example
 * ```tsx
 * function ProcessButton({ jobId }: { jobId: string }) {
 *   const { trigger, run, isLoading, isStreaming } = useRealtimeTrigger(jobId);
 *   return (
 *     <div>
 *       <button onClick={() => trigger({ sku: "ABC" })} disabled={isLoading}>
 *         {isLoading ? "Triggering..." : "Process"}
 *       </button>
 *       {run && <p>Status: {run.status} {isStreaming ? "(live)" : ""}</p>}
 *     </div>
 *   );
 * }
 * ```
 */
export const useRealtimeTrigger = (jobId: string): UseRealtimeTriggerResult => {
  const client = useStraitClient();
  const queryClient = useQueryClient();
  const [runId, setRunId] = useState<string | null>(null);

  const mutation = useMutation<Api.TriggeredJob, StraitError, unknown>({
    mutationFn: (payload?: unknown) =>
      calling(() =>
        client.jobs.trigger({
          path: { job_id: jobId as JobId },
          body: payload === undefined ? {} : { payload },
        })
      ),
    onSuccess: (answer) => {
      // A trigger that was buffered or debounced has no run yet.
      setRunId(answer.id ?? null);
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });

  const stream = useRunMessages(runId);

  return {
    trigger: (payload?: unknown) => mutation.mutate(payload),
    runId,
    run: stream.latest,
    isLoading: mutation.isPending,
    isStreaming: stream.isStreaming,
    error: mutation.error ?? stream.error,
  };
};
