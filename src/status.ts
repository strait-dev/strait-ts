/**
 * Run, workflow, and step status types with transition helpers.
 *
 * These are pure TypeScript types and functions with no XState dependency.
 * For the full XState state machines, import from `@strait/ts/fsm`.
 *
 * @module
 */

/** All valid run status values. */
export type RunStatus =
  | "delayed"
  | "queued"
  | "dequeued"
  | "executing"
  | "waiting"
  | "completed"
  | "failed"
  | "timed_out"
  | "crashed"
  | "system_failed"
  | "canceled"
  | "expired"
  | "dead_letter"
  | "replay_staged";

/** All valid workflow run status values. */
export type WorkflowRunStatus =
  | "pending"
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "timed_out"
  | "canceled";

/** All valid step run status values. */
export type StepRunStatus =
  | "pending"
  | "waiting"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "canceled";

/** Set of run statuses that indicate the run has finished. */
export const terminalRunStatuses = new Set<string>([
  "completed",
  "failed",
  "timed_out",
  "crashed",
  "system_failed",
  "canceled",
  "expired",
]);

/**
 * Check if a run status is terminal (no further transitions possible).
 *
 * @example
 * ```ts
 * isTerminalRunStatus("completed"); // true
 * isTerminalRunStatus("executing"); // false
 * ```
 */
export const isTerminalRunStatus = (status: string): boolean =>
  terminalRunStatuses.has(status);
