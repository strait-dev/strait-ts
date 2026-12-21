/**
 * Workflows: a function that calls steps, run by Strait as many times as the run needs.
 *
 * @module
 */
export { defineWorkflow, WorkflowError } from "./authoring/promise";
export type {
  Branches,
  BranchFunction,
  Duration,
  Jsonified,
  RaceResult,
  RunOptions,
  StandardResult,
  StandardSchema,
  Step,
  StepInfo,
  StepRetryPolicy,
  WorkflowDefinition,
  WorkflowOptions,
} from "./authoring/types";
