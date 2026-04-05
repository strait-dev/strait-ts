/**
 * XState v5 state machines for run, workflow, and step lifecycles.
 *
 * These machines mirror the server-side FSMs and are intended for
 * building custom dashboard UIs or client-side state validation.
 *
 * For lightweight status types and helpers without XState, import
 * directly from `@strait/ts` instead.
 *
 * @module
 */
import { type RunEvent, runMachine } from "./run-machine";

export { type RunEvent, runMachine } from "./run-machine";
export { type StepRunEvent, stepRunMachine } from "./step-run-machine";
export {
  type WorkflowRunEvent,
  workflowRunMachine,
} from "./workflow-run-machine";

// Re-export status types for backward compat
export type {
  RunStatus,
  WorkflowRunStatus,
  StepRunStatus,
} from "../status";
export { isTerminalRunStatus } from "../status";

const getValidTransitions = (
  machineStates: Record<string, unknown>,
  from: string,
): Record<string, string> => {
  const stateConfig = machineStates[from] as
    | { on?: Record<string, string> }
    | undefined;
  return (stateConfig?.on as Record<string, string>) ?? {};
};

/**
 * Check if a transition is valid for a job run by inspecting the machine definition.
 *
 * @param from - Current run status.
 * @param event - Event to attempt.
 * @returns `true` if the transition is valid.
 *
 * @example
 * ```ts
 * canTransitionRun("executing", "COMPLETE"); // true
 * canTransitionRun("completed", "EXECUTE"); // false
 * ```
 */
export const canTransitionRun = (from: string, event: RunEvent): boolean => {
  const transitions = getValidTransitions(
    runMachine.config.states as Record<string, unknown>,
    from,
  );
  return event in transitions;
};
