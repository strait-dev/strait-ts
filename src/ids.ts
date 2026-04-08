/**
 * Branded ID types for compile-time safety across SDK boundaries.
 *
 * Each branded type is a `string` at runtime but carries a phantom brand
 * at the type level, preventing accidental swaps between different entity
 * IDs. Use the constructor functions to create branded values:
 *
 * @example
 * ```ts
 * import { RunId, JobId } from "@strait/ts";
 *
 * const runId = RunId("run_abc123");
 * const jobId = JobId("job_xyz789");
 *
 * // Type error: RunId is not assignable to JobId
 * // const wrong: JobId = runId;
 * ```
 *
 * @module
 */

type Brand<K extends string> = { readonly __brand: K };

/** Branded identifier for a job run. */
export type RunId = string & Brand<"RunId">;
/** Creates a branded {@link RunId} from a plain string. */
export const RunId = (value: string): RunId => value as RunId;

/** Branded identifier for a job definition. */
export type JobId = string & Brand<"JobId">;
/** Creates a branded {@link JobId} from a plain string. */
export const JobId = (value: string): JobId => value as JobId;

/** Branded identifier for a workflow definition. */
export type WorkflowId = string & Brand<"WorkflowId">;
/** Creates a branded {@link WorkflowId} from a plain string. */
export const WorkflowId = (value: string): WorkflowId => value as WorkflowId;

/** Branded identifier for a workflow run. */
export type WorkflowRunId = string & Brand<"WorkflowRunId">;
/** Creates a branded {@link WorkflowRunId} from a plain string. */
export const WorkflowRunId = (value: string): WorkflowRunId =>
  value as WorkflowRunId;

/** Branded identifier for a project. */
export type ProjectId = string & Brand<"ProjectId">;
/** Creates a branded {@link ProjectId} from a plain string. */
export const ProjectId = (value: string): ProjectId => value as ProjectId;

/** Branded identifier for a deployment version. */
export type DeploymentId = string & Brand<"DeploymentId">;
/** Creates a branded {@link DeploymentId} from a plain string. */
export const DeploymentId = (value: string): DeploymentId =>
  value as DeploymentId;

/** Branded identifier for an environment. */
export type EnvironmentId = string & Brand<"EnvironmentId">;
/** Creates a branded {@link EnvironmentId} from a plain string. */
export const EnvironmentId = (value: string): EnvironmentId =>
  value as EnvironmentId;

/** Branded identifier for an event source. */
export type EventSourceId = string & Brand<"EventSourceId">;
/** Creates a branded {@link EventSourceId} from a plain string. */
export const EventSourceId = (value: string): EventSourceId =>
  value as EventSourceId;

/** Branded identifier for a workflow step run. */
export type StepRunId = string & Brand<"StepRunId">;
/** Creates a branded {@link StepRunId} from a plain string. */
export const StepRunId = (value: string): StepRunId => value as StepRunId;

/** Branded identifier for a batch operation. */
export type BatchOperationId = string & Brand<"BatchOperationId">;
/** Creates a branded {@link BatchOperationId} from a plain string. */
export const BatchOperationId = (value: string): BatchOperationId =>
  value as BatchOperationId;
