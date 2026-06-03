/**
 * `@strait/ts/worker` — long-lived bidi-streaming worker against the
 * Strait `WorkerService.StreamTasks` RPC.
 *
 * The package is transport-agnostic: callers wire a {@link WorkerTransport}
 * (typically the Connect / gRPC adapter, but tests can substitute an
 * in-memory channel). See {@link createWorker} for the public entry point.
 */

export type { WorkerHandle, WorkerOptions } from "./client";
export { createWorker } from "./client";
export type { AnyWorkerJob, TaskHandle, WorkerJob } from "./dispatch";
export { createDispatcher } from "./dispatch";
export { drainTasks } from "./drain";
export {
  type BackoffConfig,
  computeBackoffMs,
  DEFAULT_BACKOFF,
} from "./reconnect";
export type {
  Span,
  SpanAttributes,
  Tracer,
  WorkerTracingHooks,
} from "./tracing";
export { withSpan } from "./tracing";
export type {
  Acknowledged,
  CancelTask,
  Heartbeat,
  InFlightTask,
  LogLine,
  ServerMessage,
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerRegistration,
  WorkerTransport,
} from "./types";
