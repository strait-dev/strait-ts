import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { useSSE } from "./use-sse";

/**
 * Result from {@link useRunStatus}.
 */
export type UseRunStatusResult = {
  readonly status: string | undefined;
  readonly logs: readonly unknown[];
  readonly progress: number | undefined;
  readonly output: unknown;
  readonly cost: unknown;
  readonly isStreaming: boolean;
  readonly isLoading: boolean;
  readonly error: unknown;
};

/**
 * Subscribes to real-time status updates for a run via SSE.
 *
 * Seeds with initial data from a TanStack Query fetch, then merges
 * live SSE events into the query cache for automatic UI updates.
 *
 * @param runId - The run identifier to subscribe to.
 * @returns Real-time run status, logs, progress, output, and cost.
 *
 * @example
 * ```tsx
 * function RunDashboard({ runId }: { runId: string }) {
 *   const { status, logs, progress, isStreaming } = useRunStatus(runId);
 *   return (
 *     <div>
 *       <p>Status: {status} {isStreaming ? "(live)" : ""}</p>
 *       <progress value={progress} max={100} />
 *       <ul>{logs.map((log, i) => <li key={i}>{String(log)}</li>)}</ul>
 *     </div>
 *   );
 * }
 * ```
 */
export const useRunStatus = (runId: string): UseRunStatusResult => {
  const client = useStraitClient();
  const queryClient = useQueryClient();
  const { baseUrl } = client.config;
  const authHeaders = client.getAuthHeaders();

  const query = useQuery({
    queryKey: ["strait", "run", runId],
    queryFn: () =>
      client.operationsPromise.getV1RunsByRunID({
        pathParams: { runID: runId },
      }),
  });

  const sseUrl = baseUrl
    ? `${baseUrl}/v1/runs/${runId}/stream`
    : null;

  const sse = useSSE<Record<string, unknown>>(sseUrl, {
    transport: "fetch",
    headers:
      Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
  });

  useEffect(() => {
    if (sse.data) {
      queryClient.setQueryData(
        ["strait", "run", runId],
        (old: Record<string, unknown> | undefined) => ({
          ...old,
          ...sse.data,
        }),
      );
    }
  }, [sse.data, queryClient, runId]);

  const runData = query.data as Record<string, unknown> | undefined;

  return {
    status: (sse.data?.status ?? runData?.status) as string | undefined,
    logs: (sse.data?.logs ?? []) as readonly unknown[],
    progress: (sse.data?.progress ?? runData?.progress) as number | undefined,
    output: sse.data?.output ?? runData?.output,
    cost: sse.data?.cost ?? runData?.cost,
    isStreaming: sse.isConnected,
    isLoading: query.isLoading,
    error: query.error ?? sse.error,
  };
};
