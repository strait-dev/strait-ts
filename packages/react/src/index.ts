/**
 * `@strait/react`: React hooks for the Strait API v2.
 *
 * TanStack Query data hooks on the v2 client of `@strait/ts` (pages of jobs and runs, a run, trigger, cancel), live
 * hooks that follow a run's stream through the client (status, workflow steps, trigger and follow), and SSE hooks
 * for the chunk and log streams of a run.
 *
 * @module
 */

// Context and Provider
export {
  StraitContext,
  type StraitContextValue,
  type StraitStreams,
  useStraitClient,
} from "./context";
export { StraitProvider, type StraitProviderProps } from "./provider";

// SSE Primitive (advanced usage)
export {
  useSSE,
  type UseSSEResult,
  type UseSSEOptions,
  type SSEConnectionState,
} from "./sse/use-sse";

// Live hooks
export { useRunStatus, type UseRunStatusResult } from "./sse/use-run-status";
export {
  useLLMStream,
  type UseLLMStreamOptions,
  type UseLLMStreamResult,
} from "./sse/use-llm-stream";
export {
  type RunLogLine,
  useRunLogs,
  type UseRunLogsResult,
} from "./sse/use-run-logs";
export {
  useWorkflowProgress,
  type UseWorkflowProgressResult,
} from "./sse/use-workflow-progress";

// Trigger Hooks
export {
  useRealtimeTrigger,
  type UseRealtimeTriggerResult,
} from "./triggers/use-realtime-trigger";

// Data Hooks (TanStack Query)
export { useJobs, type UseJobsOptions } from "./data/use-jobs";
export { useRuns, type UseRunsOptions } from "./data/use-runs";
export { useRun } from "./data/use-run";
export { useTriggerJob, type TriggerJobInput } from "./data/use-trigger-job";
export { useCancelRun } from "./data/use-cancel-run";

// Utility Hooks
export {
  useStraitConnection,
  type UseStraitConnectionOptions,
  type UseStraitConnectionResult,
} from "./utils/use-strait-connection";
