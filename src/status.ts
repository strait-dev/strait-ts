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

/** All possible events for the job run FSM. */
export type RunEvent =
  | "ENQUEUE"
  | "DEQUEUE"
  | "EXECUTE"
  | "COMPLETE"
  | "FAIL"
  | "TIMEOUT"
  | "CRASH"
  | "SYSTEM_FAIL"
  | "CANCEL"
  | "EXPIRE"
  | "WAIT"
  | "REQUEUE"
  | "DEAD_LETTER"
  | "REPLAY";

/**
 * Static transition table for the job run FSM.
 *
 * Maps each status to the set of events it accepts. Derived from the
 * XState machine definition but has no XState dependency.
 */
const runTransitions: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  delayed: { ENQUEUE: "queued", CANCEL: "canceled", EXPIRE: "expired" },
  queued: { DEQUEUE: "dequeued", CANCEL: "canceled", EXPIRE: "expired" },
  dequeued: {
    EXECUTE: "executing",
    REQUEUE: "queued",
    CANCEL: "canceled",
    SYSTEM_FAIL: "system_failed",
  },
  executing: {
    COMPLETE: "completed",
    FAIL: "failed",
    TIMEOUT: "timed_out",
    CRASH: "crashed",
    CANCEL: "canceled",
    WAIT: "waiting",
    REQUEUE: "queued",
    SYSTEM_FAIL: "system_failed",
    DEAD_LETTER: "dead_letter",
  },
  waiting: {
    EXECUTE: "executing",
    COMPLETE: "completed",
    FAIL: "failed",
    CANCEL: "canceled",
    TIMEOUT: "timed_out",
  },
  dead_letter: { REQUEUE: "queued", REPLAY: "replay_staged" },
  replay_staged: { ENQUEUE: "queued", CANCEL: "canceled" },
};

/**
 * Check if a transition is valid for a job run.
 *
 * Uses a static transition table -- no XState dependency. For the full
 * XState machine, import `canTransitionRun` from `@strait/ts/fsm`.
 *
 * @param from - Current run status.
 * @param event - Event to attempt.
 * @returns `true` if the transition is valid.
 *
 * @example
 * ```ts
 * canTransitionRun("executing", "COMPLETE"); // true
 * canTransitionRun("completed", "EXECUTE"); // false (terminal)
 * ```
 */
export const canTransitionRun = (from: string, event: RunEvent): boolean =>
  event in (runTransitions[from] ?? {});

/**
 * Returns the target status for a transition, or `undefined` if invalid.
 *
 * @param from - Current run status.
 * @param event - Event to apply.
 * @returns The new status, or `undefined` if the transition is not valid.
 */
export const getTransitionTarget = (
  from: string,
  event: RunEvent
): string | undefined => runTransitions[from]?.[event];
