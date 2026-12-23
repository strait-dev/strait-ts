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
export { useCancelRun } from "./data/use-cancel-run";
// Data Hooks (TanStack Query)
export { type UseJobsOptions, useJobs } from "./data/use-jobs";
export { useRun } from "./data/use-run";
export { type UseRunsOptions, useRuns } from "./data/use-runs";
export { type TriggerJobInput, useTriggerJob } from "./data/use-trigger-job";
export { StraitProvider, type StraitProviderProps } from "./provider";
export {
  type UseLLMStreamOptions,
  type UseLLMStreamResult,
  useLLMStream,
} from "./sse/use-llm-stream";
export {
  type RunLogLine,
  type UseRunLogsResult,
  useRunLogs,
} from "./sse/use-run-logs";
// Live hooks
export { type UseRunStatusResult, useRunStatus } from "./sse/use-run-status";
// SSE Primitive (advanced usage)
export {
  type SSEConnectionState,
  type UseSSEOptions,
  type UseSSEResult,
  useSSE,
} from "./sse/use-sse";
export {
  type UseWorkflowProgressResult,
  useWorkflowProgress,
} from "./sse/use-workflow-progress";
// Trigger Hooks
export {
  type UseRealtimeTriggerResult,
  useRealtimeTrigger,
} from "./triggers/use-realtime-trigger";

// Utility Hooks
export {
  type UseStraitConnectionOptions,
  type UseStraitConnectionResult,
  useStraitConnection,
} from "./utils/use-strait-connection";
