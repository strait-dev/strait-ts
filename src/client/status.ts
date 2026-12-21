/**
 * The statuses of a run of v2, from the `Run` schema of the API.
 *
 * @module
 */
import type { Run } from "./_generated/types";

/**
 * Every status a run of any kind can have.
 *
 * @example
 * ```ts
 * import { RUN_STATUSES } from "@strait/ts";
 *
 * const count = RUN_STATUSES.length; // 11
 * ```
 */
export const RUN_STATUSES = [
  "scheduled",
  "queued",
  "running",
  "waiting",
  "paused",
  "completed",
  "failed",
  "timed_out",
  "expired",
  "canceled",
  "dead_letter",
] as const satisfies readonly Run["status"][];

/**
 * The status of a run.
 *
 * @example
 * ```ts
 * import type { RunStatus } from "@strait/ts";
 *
 * const status: RunStatus = "waiting";
 * ```
 */
export type RunStatus = (typeof RUN_STATUSES)[number];

/**
 * The statuses in which a run has ended. A dead letter has ended until somebody replays it, which starts a new run.
 *
 * @example
 * ```ts
 * import { ENDED_RUN_STATUSES } from "@strait/ts";
 *
 * const ended = ENDED_RUN_STATUSES.includes("canceled"); // true
 * ```
 */
export const ENDED_RUN_STATUSES = [
  "completed",
  "failed",
  "timed_out",
  "expired",
  "canceled",
  "dead_letter",
] as const satisfies readonly RunStatus[];

const ended: ReadonlySet<string> = new Set(ENDED_RUN_STATUSES);

/**
 * Whether a run in this status has ended: no step of it runs again.
 *
 * @example
 * ```ts
 * import { isRunEnded } from "@strait/ts";
 *
 * isRunEnded("completed"); // true
 * isRunEnded("waiting"); // false
 * ```
 */
export const isRunEnded = (status: RunStatus): boolean => ended.has(status);
