/**
 * `@strait/react` -- React hooks for the Strait SDK.
 *
 * Real-time SSE hooks, TanStack Query data hooks, and mutation helpers
 * for building dashboards and job management UIs.
 *
 * @module
 */

// Context and Provider
export { StraitContext, useStraitClient } from "./context";
export { StraitProvider, type StraitProviderProps } from "./provider";

// SSE Primitive (advanced usage)
export {
  useSSE,
  type UseSSEResult,
  type UseSSEOptions,
  type SSEConnectionState,
} from "./sse/use-sse";

// SSE Real-Time Hooks
export { useRunStatus, type UseRunStatusResult } from "./sse/use-run-status";
export { useLLMStream, type UseLLMStreamResult } from "./sse/use-llm-stream";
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
  type UseStraitConnectionResult,
} from "./utils/use-strait-connection";
