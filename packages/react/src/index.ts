/**
 * `@strait/react`: React hooks for the Strait API v2.
 *
 * `createHooks<typeof app>()` makes the typed hooks for the pages of your users: they trigger, follow a run and read
 * its output and its text through `createBrowserRoute()` of `@strait/ts/browser-route`.
 *
 * With {@link StraitProvider} and a client of `@strait/ts` there are also hooks for a dashboard of a whole project:
 * pages of jobs and runs, a run, cancel, the steps of a workflow run, and the text and log streams of any run.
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
// The typed hooks of an app
export {
  type AppHooks,
  type CreateHooksOptions,
  createHooks,
} from "./typed/create-hooks";
export type {
  AppRun,
  AppRunError,
  TriggeredRun,
  TriggerJobInput,
  UseRunStatusResult,
  UseTriggerResult,
} from "./typed/types";
// Utility Hooks
export {
  type UseStraitConnectionOptions,
  type UseStraitConnectionResult,
  useStraitConnection,
} from "./utils/use-strait-connection";
