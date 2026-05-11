import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { useSSE } from "../sse/use-sse";

/**
 * Result from {@link useRealtimeTrigger}.
 */
export type UseRealtimeTriggerResult = {
  readonly trigger: (payload?: unknown) => void;
  readonly run: Record<string, unknown> | null;
  readonly isLoading: boolean;
  readonly isStreaming: boolean;
  readonly error: unknown;
};

/**
 * Triggers a job and subscribes to real-time results via SSE.
 *
 * Combines `useTriggerJob` with `useRunStatus` in a single hook -- trigger
 * the job, then automatically subscribe to the run's event stream.
 *
 * @param jobSlug - The job slug to trigger.
 * @returns Trigger function, live run data, loading/streaming states.
 *
 * @example
 * ```tsx
 * function TriggerButton() {
 *   const { trigger, run, isLoading, isStreaming } = useRealtimeTrigger("process-data");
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
export const useRealtimeTrigger = (
  jobSlug: string,
): UseRealtimeTriggerResult => {
  const client = useStraitClient();
  const queryClient = useQueryClient();
  const { baseUrl } = client.config;
  const authHeaders = client.getAuthHeaders();
  const [runId, setRunId] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (payload?: unknown) => {
      const result = (await client.operationsPromise.postV1JobsByJobIDTrigger({
        pathParams: { jobID: jobSlug },
        body: payload ? { payload } : undefined,
      })) as { id: string };
      return result;
    },
    onSuccess: (result) => {
      setRunId(result.id);
      queryClient.invalidateQueries({ queryKey: ["strait", "runs"] });
    },
  });

  const sseUrl =
    runId && baseUrl
      ? `${baseUrl}/v1/runs/${runId}/stream`
      : null;

  const sse = useSSE<Record<string, unknown>>(sseUrl, {
    transport: "fetch",
    headers:
      Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
  });

  return {
    trigger: (payload?: unknown) => mutation.mutate(payload),
    run: sse.data,
    isLoading: mutation.isPending,
    isStreaming: sse.isConnected,
    error: mutation.error ?? sse.error,
  };
};
