import type {
  Api,
  RunId,
  RunStatus,
  RunStreamMessage,
  StraitError,
} from "@strait/ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useStraitClient } from "../context";
import { useReadAgain } from "../data/use-read-again";
import { calling } from "../errors";
import { useRunMessages } from "./use-run-messages";

/**
 * Result from {@link useRunStatus}.
 */
export type UseRunStatusResult = {
  /** The run as `GET /v2/runs/{run_id}` gives it, with the status of the last message. */
  readonly run: Api.Run | undefined;
  /** The status now: the last message's, else the run's. */
  readonly status: string | undefined;
  /** The result of the run once it completed. */
  readonly result: unknown;
  /** The error of the run once it failed. */
  readonly runError: string | undefined;
  /** Whether the run's stream is open. */
  readonly isStreaming: boolean;
  readonly isLoading: boolean;
  /** An error of the read or of the stream, not of the run. */
  readonly error: StraitError | null;
};

/** The statuses in which a run has ended, as `ENDED_RUN_STATUSES` of `@strait/ts` lists them. */
const ended: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "timed_out",
  "expired",
  "canceled",
  "dead_letter",
] satisfies RunStatus[]);

/**
 * Follows the status of a run live. It reads the run with TanStack Query, then follows
 * `GET /v2/runs/{run_id}/stream` through the client until the run has ended: each status goes into the query cache,
 * and the run is read again when it ends, for its result and error.
 *
 * @param runId - The run id (`run_...`).
 * @returns The run, its status, result and error, and the state of the stream.
 *
 * @example
 * ```tsx
 * function RunBadge({ runId }: { runId: string }) {
 *   const { status, isStreaming } = useRunStatus(runId);
 *   return <span>{status}{isStreaming ? " (live)" : ""}</span>;
 * }
 * ```
 */
export const useRunStatus = (runId: string): UseRunStatusResult => {
  const client = useStraitClient();
  const queryClient = useQueryClient();
  const key = ["strait", "run", runId];

  const query = useQuery<Api.Run, StraitError>({
    queryKey: key,
    queryFn: () =>
      calling(() => client.runs.get({ path: { run_id: runId as RunId } })),
  });

  const readAgain = useReadAgain(key, query.isFetching);
  const onMessage = useCallback(
    (message: RunStreamMessage) => {
      const { status } = message;
      if (status === undefined) {
        return;
      }
      queryClient.setQueryData(
        ["strait", "run", runId],
        (old: Api.Run | undefined) =>
          old === undefined
            ? old
            : { ...old, status: status as Api.Run["status"] }
      );
      if (ended.has(status)) {
        readAgain();
      }
    },
    [queryClient, runId, readAgain]
  );

  const stream = useRunMessages(runId, onMessage);
  const run = query.data;

  return {
    run,
    status: stream.latest?.status ?? run?.status,
    result: stream.latest?.result ?? run?.result,
    runError: stream.latest?.error ?? run?.error,
    isStreaming: stream.isStreaming,
    isLoading: query.isLoading,
    error: query.error ?? stream.error,
  };
};
