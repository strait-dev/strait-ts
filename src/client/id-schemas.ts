/**
 * The Effect Schema of each branded id of `./ids`: a string on the wire, the branded type in code.
 *
 * @module
 */
import { Predicate, Schema } from "effect";
import type * as Ids from "./ids";

// The type is the branded id; on the wire it is the same string.
const idSchema = <A extends string>(name: string): Schema.Codec<A> =>
  Schema.declare((value): value is A => Predicate.isString(value), {
    identifier: name,
  });

/** The schema of {@link Ids.RunId}. */
export const RunId = idSchema<Ids.RunId>("RunId");
/** The schema of {@link Ids.JobId}. */
export const JobId = idSchema<Ids.JobId>("JobId");
/** The schema of {@link Ids.PipelineId}. */
export const PipelineId = idSchema<Ids.PipelineId>("PipelineId");
/** The schema of {@link Ids.WorkflowId}. */
export const WorkflowId = idSchema<Ids.WorkflowId>("WorkflowId");
/** The schema of {@link Ids.ProjectId}. */
export const ProjectId = idSchema<Ids.ProjectId>("ProjectId");
/** The schema of {@link Ids.EnvironmentId}. */
export const EnvironmentId = idSchema<Ids.EnvironmentId>("EnvironmentId");
/** The schema of {@link Ids.EventSourceId}. */
export const EventSourceId = idSchema<Ids.EventSourceId>("EventSourceId");
/** The schema of {@link Ids.ScheduleId}. */
export const ScheduleId = idSchema<Ids.ScheduleId>("ScheduleId");
/** The schema of {@link Ids.WorkerId}. */
export const WorkerId = idSchema<Ids.WorkerId>("WorkerId");
/** The schema of {@link Ids.DeploymentId}. */
export const DeploymentId = idSchema<Ids.DeploymentId>("DeploymentId");

/** The type of {@link RunId}, for modules that import the schemas only. */
export type RunIdType = Ids.RunId;
