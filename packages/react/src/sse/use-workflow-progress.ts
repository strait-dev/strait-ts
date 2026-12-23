import type { Api, RunId, StraitError } from "@strait/ts";
import { useQuery } from "@tanstack/react-query";

import { useStraitClient } from "../context";
import { useReadAgain } from "../data/use-read-again";
import { calling } from "../errors";
import { useRunMessages } from "./use-run-messages";
import type { SSEConnectionState } from "./use-sse";

/**
 * Result from {@link useWorkflowProgress}.
 */
export type UseWorkflowProgressResult = {
  /** The steps of the run, from `GET /v2/runs/{run_id}/steps`. */
  readonly steps: readonly Api.RunStep[];
  /** How many steps have completed. */
  readonly completedCount: number;
  readonly totalCount: number;
  /** Whether there are steps and every one has completed. */
  readonly isComplete: boolean;
  /** The status of the run: the last message's. */
  readonly status: string | undefined;
  readonly isLoading: boolean;
  /** The run's stream: `connected` while the run is followed, `closed` once it has ended. */
  readonly connection: SSEConnectionState;
  readonly error: StraitError | null;
};

/**
 * Follows the steps of a workflow or pipeline run live. It reads the first page of
 * `GET /v2/runs/{run_id}/steps` (the page envelope's `data`), then follows the run's stream through the client and
 * reads the steps again on each change of the run.
 *
 * @param runId - The run id (`run_...`) of the workflow or pipeline run.
 * @returns The steps, how many completed, and the state of the stream.
 *
 * @example
 * ```tsx
 * function WorkflowTracker({ runId }: { runId: string }) {
 *   const { completedCount, totalCount, isComplete } = useWorkflowProgress(runId);
 *   return <p>{completedCount}/{totalCount} steps {isComplete ? "done" : "running"}</p>;
 * }
 * ```
 */
export const useWorkflowProgress = (
  runId: string
): UseWorkflowProgressResult => {
  const client = useStraitClient();

  const query = useQuery<Api.PageRunStep, StraitError>({
    queryKey: ["strait", "runSteps", runId],
    queryFn: () =>
      calling(() =>
        client.runs.listSteps({ path: { run_id: runId as RunId } })
      ),
  });

  const readAgain = useReadAgain(
    ["strait", "runSteps", runId],
    query.isFetching
  );
  const stream = useRunMessages(runId, readAgain);
  const steps = query.data?.data ?? [];
  const completedCount = steps.filter(
    (step) => step.status === "completed"
  ).length;

  return {
    steps,
    completedCount,
    totalCount: steps.length,
    isComplete: steps.length > 0 && completedCount === steps.length,
    status: stream.latest?.status,
    isLoading: query.isLoading,
    connection: stream.connection,
    error: query.error ?? stream.error,
  };
};
