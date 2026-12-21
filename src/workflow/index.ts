/**
 * Workflows: a function that calls steps, run by Strait as many times as the run needs.
 *
 * @module
 */
export type {
  AnyDeclaredError,
  DeclaredErrorArgs,
  DeclaredErrorClass,
  DeclaredErrorInstance,
  DeclaredErrorOptions,
} from "./authoring/declared";
export { defineError } from "./authoring/declared";
export { defineWorkflow } from "./authoring/promise";
export type {
  AllOptions,
  AllResult,
  AnyWorkflow,
  Branches,
  BranchFunction,
  Duration,
  EventFilter,
  EventWait,
  InputOf,
  InvokeOptions,
  InvokeTarget,
  JobTarget,
  Jsonified,
  OutputOf,
  RaceResult,
  RunOptions,
  SelectResult,
  SelectWait,
  StandardResult,
  StandardSchema,
  Step,
  StepInfo,
  StepRetryPolicy,
  WorkflowDefinition,
  WorkflowOptions,
} from "./authoring/types";
export { WorkflowError } from "./authoring/workflow-error";
