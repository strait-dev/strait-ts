/**
 * Branded ids. Each is a `string` at run time, with a type that keeps one kind of id from being passed where
 * another is expected. The client returns them branded, so an id read from one call goes into the next as is.
 *
 * @module
 */

declare const brand: unique symbol;

/**
 * A `string` that the type system knows to be an id of kind `K`.
 *
 * @example
 * ```ts
 * import type { Id } from "@strait/ts";
 *
 * type InvoiceId = Id<"InvoiceId">;
 * const invoice = "inv_1" as InvoiceId;
 * ```
 */
export type Id<K extends string> = string & { readonly [brand]: K };

/**
 * The id of a run of a job, a pipeline or a workflow (`run_...`).
 *
 * @example
 * ```ts
 * import { RunId } from "@strait/ts";
 *
 * const runId = RunId("run_01HX8BQNP4");
 * ```
 */
export type RunId = Id<"RunId">;
/**
 * Brands a string as a {@link RunId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { RunId } from "@strait/ts";
 *
 * const runId = RunId("run_01HX8BQNP4");
 * ```
 */
export const RunId = (value: string): RunId => value as RunId;

/**
 * The id of a job.
 *
 * @example
 * ```ts
 * import { JobId } from "@strait/ts";
 *
 * const jobId = JobId("job_01HX8BQNP4");
 * ```
 */
export type JobId = Id<"JobId">;
/**
 * Brands a string as a {@link JobId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { JobId } from "@strait/ts";
 *
 * const jobId = JobId("job_01HX8BQNP4");
 * ```
 */
export const JobId = (value: string): JobId => value as JobId;

/**
 * The id of a pipeline.
 *
 * @example
 * ```ts
 * import { PipelineId } from "@strait/ts";
 *
 * const pipelineId = PipelineId("pip_01HX8BQNP4");
 * ```
 */
export type PipelineId = Id<"PipelineId">;
/**
 * Brands a string as a {@link PipelineId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { PipelineId } from "@strait/ts";
 *
 * const pipelineId = PipelineId("pip_01HX8BQNP4");
 * ```
 */
export const PipelineId = (value: string): PipelineId => value as PipelineId;

/**
 * The id of a workflow.
 *
 * @example
 * ```ts
 * import { WorkflowId } from "@strait/ts";
 *
 * const workflowId = WorkflowId("wf_01HX8BQNP4");
 * ```
 */
export type WorkflowId = Id<"WorkflowId">;
/**
 * Brands a string as a {@link WorkflowId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { WorkflowId } from "@strait/ts";
 *
 * const workflowId = WorkflowId("wf_01HX8BQNP4");
 * ```
 */
export const WorkflowId = (value: string): WorkflowId => value as WorkflowId;

/**
 * The id of a project.
 *
 * @example
 * ```ts
 * import { ProjectId } from "@strait/ts";
 *
 * const projectId = ProjectId("proj_01HX8BQNP4");
 * ```
 */
export type ProjectId = Id<"ProjectId">;
/**
 * Brands a string as a {@link ProjectId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { ProjectId } from "@strait/ts";
 *
 * const projectId = ProjectId("proj_01HX8BQNP4");
 * ```
 */
export const ProjectId = (value: string): ProjectId => value as ProjectId;

/**
 * The id of an environment.
 *
 * @example
 * ```ts
 * import { EnvironmentId } from "@strait/ts";
 *
 * const environmentId = EnvironmentId("env_01HX8BQNP4");
 * ```
 */
export type EnvironmentId = Id<"EnvironmentId">;
/**
 * Brands a string as an {@link EnvironmentId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { EnvironmentId } from "@strait/ts";
 *
 * const environmentId = EnvironmentId("env_01HX8BQNP4");
 * ```
 */
export const EnvironmentId = (value: string): EnvironmentId =>
  value as EnvironmentId;

/**
 * The id of an event source.
 *
 * @example
 * ```ts
 * import { EventSourceId } from "@strait/ts";
 *
 * const eventSourceId = EventSourceId("evs_01HX8BQNP4");
 * ```
 */
export type EventSourceId = Id<"EventSourceId">;
/**
 * Brands a string as an {@link EventSourceId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { EventSourceId } from "@strait/ts";
 *
 * const eventSourceId = EventSourceId("evs_01HX8BQNP4");
 * ```
 */
export const EventSourceId = (value: string): EventSourceId =>
  value as EventSourceId;

/**
 * The id of a schedule.
 *
 * @example
 * ```ts
 * import { ScheduleId } from "@strait/ts";
 *
 * const scheduleId = ScheduleId("sch_01HX8BQNP4");
 * ```
 */
export type ScheduleId = Id<"ScheduleId">;
/**
 * Brands a string as a {@link ScheduleId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { ScheduleId } from "@strait/ts";
 *
 * const scheduleId = ScheduleId("sch_01HX8BQNP4");
 * ```
 */
export const ScheduleId = (value: string): ScheduleId => value as ScheduleId;

/**
 * The id of a connected worker.
 *
 * @example
 * ```ts
 * import { WorkerId } from "@strait/ts";
 *
 * const workerId = WorkerId("wrk_01HX8BQNP4");
 * ```
 */
export type WorkerId = Id<"WorkerId">;
/**
 * Brands a string as a {@link WorkerId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { WorkerId } from "@strait/ts";
 *
 * const workerId = WorkerId("wrk_01HX8BQNP4");
 * ```
 */
export const WorkerId = (value: string): WorkerId => value as WorkerId;

/**
 * The id of a deployment.
 *
 * @example
 * ```ts
 * import { DeploymentId } from "@strait/ts";
 *
 * const deploymentId = DeploymentId("dep_01HX8BQNP4");
 * ```
 */
export type DeploymentId = Id<"DeploymentId">;
/**
 * Brands a string as a {@link DeploymentId}. It does not check the value.
 *
 * @example
 * ```ts
 * import { DeploymentId } from "@strait/ts";
 *
 * const deploymentId = DeploymentId("dep_01HX8BQNP4");
 * ```
 */
export const DeploymentId = (value: string): DeploymentId =>
  value as DeploymentId;
