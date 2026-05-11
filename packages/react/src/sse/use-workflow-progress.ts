import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { useSSE } from "./use-sse";

/**
 * Result from {@link useWorkflowProgress}.
 */
export type UseWorkflowProgressResult = {
  readonly steps: readonly unknown[];
  readonly completedCount: number;
  readonly totalCount: number;
  readonly isComplete: boolean;
  readonly isLoading: boolean;
  readonly isConnected: boolean;
  readonly error: unknown;
};

/**
 * Subscribes to real-time workflow progress via SSE.
 *
 * @param workflowRunId - The workflow run identifier.
 * @returns Step progress, completion counts, and connection status.
 *
 * @example
 * ```tsx
 * function WorkflowTracker({ id }: { id: string }) {
 *   const { completedCount, totalCount, isComplete } = useWorkflowProgress(id);
 *   return <p>{completedCount}/{totalCount} steps {isComplete ? "done" : "running"}</p>;
 * }
 * ```
 */
export const useWorkflowProgress = (
  workflowRunId: string,
): UseWorkflowProgressResult => {
  const client = useStraitClient();
  const queryClient = useQueryClient();
  const { baseUrl } = client.config;
  const authHeaders = client.getAuthHeaders();

  const query = useQuery({
    queryKey: ["strait", "workflowRun", workflowRunId],
    queryFn: () =>
      client.operationsPromise.getV1WorkflowRunsByWorkflowRunID({
        pathParams: { workflowRunID: workflowRunId },
      }),
  });

  const sseUrl = baseUrl
    ? `${baseUrl}/v1/runs/${workflowRunId}/stream`
    : null;

  const sse = useSSE<Record<string, unknown>>(sseUrl, {
    transport: "fetch",
    headers:
      Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
  });

  useEffect(() => {
    if (sse.data) {
      queryClient.setQueryData(
        ["strait", "workflowRun", workflowRunId],
        (old: Record<string, unknown> | undefined) => ({
          ...old,
          ...sse.data,
        }),
      );
    }
  }, [sse.data, queryClient, workflowRunId]);

  const runData = query.data as Record<string, unknown> | undefined;
  const steps = ((sse.data?.steps ?? runData?.steps ?? []) as readonly unknown[]);
  const completedCount = steps.filter(
    (s) => (s as Record<string, unknown>)?.status === "completed",
  ).length;

  return {
    steps,
    completedCount,
    totalCount: steps.length,
    isComplete:
      steps.length > 0 && completedCount === steps.length,
    isLoading: query.isLoading,
    isConnected: sse.isConnected,
    error: query.error ?? sse.error,
  };
};
