/**
 * The seam for code-first workflows on a worker. The worker registers the workflows of
 * {@link WorkflowCalls}, routes each assignment that has a `workflow_call` to it, and carries its step
 * saves on the stream: `save` sends a `step_save`, waits for the `step_save_reply` with the same
 * `save_id`, and sends it again after a reconnect until it has an answer. The workflow module fills
 * the seam (sdk.md PR 11). Until then {@link noWorkflows} registers none and refuses every workflow call
 * with a typed refusal.
 *
 * @module
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { Context, Effect, Layer } from "effect";

import type {
  StepSaveReply,
  StepSaveSchema,
  TaskAssignment,
  ValueRef,
  WorkflowCall,
  WorkflowDefinitionSchema,
  WorkflowOutcomeSchema,
  WorkflowRegistered,
} from "./_generated/worker/v1/worker_pb";

/** A step save of one call, without the fields of the call that the worker fills in. */
export type StepSaveInit = Omit<
  MessageInitShape<typeof StepSaveSchema>,
  "$typeName" | "runId" | "assignmentId" | "claimGeneration"
> & { readonly saveId: bigint };

/** What the worker gives a workflow call. */
export interface WorkflowCallScope {
  readonly assignment: TaskAssignment;
  readonly call: WorkflowCall;
  /** Saves steps, all or none, and gives the gateway's answer. Interrupting it leaves the save to the next call. */
  readonly save: (save: StepSaveInit) => Effect.Effect<StepSaveReply>;
}

/** How a workflow call ended, and the output of a run that completed. */
export interface WorkflowAnswer {
  readonly outcome: MessageInitShape<typeof WorkflowOutcomeSchema>;
  readonly output?:
    | { readonly inline: Uint8Array }
    | { readonly ref: ValueRef }
    | undefined;
}

/**
 * The workflows a worker serves. The workflow module provides it; a worker without workflows uses
 * {@link noWorkflows}.
 *
 * @example
 * ```ts
 * import { Effect } from "effect"
 * import { WorkflowCalls } from "@strait/ts/worker"
 *
 * const count = Effect.map(WorkflowCalls.asEffect(), (calls) => calls.definitions.length)
 * ```
 */
export class WorkflowCalls extends Context.Service<
  WorkflowCalls,
  {
    /** The workflows to register, sent in `registration.workflows`. */
    readonly definitions: readonly MessageInitShape<
      typeof WorkflowDefinitionSchema
    >[];
    /** The code version of the workflows; required when there is one. */
    readonly codeVersion: string;
    /** What the gateway made of each workflow, from `connected.workflows`. */
    readonly registered: (
      workflows: readonly WorkflowRegistered[]
    ) => Effect.Effect<void>;
    /** Runs one call. It never fails: every failure is an outcome. */
    readonly run: (scope: WorkflowCallScope) => Effect.Effect<WorkflowAnswer>;
  }
>()("@strait/ts/worker/workflow/WorkflowCalls") {}

/** The refusal of a workflow call by a worker that serves no workflows. */
export const refuseWorkflowCall = (
  scope: WorkflowCallScope
): WorkflowAnswer => ({
  outcome: {
    outcome: "failed",
    error: {
      message: `This worker does not serve the workflow "${scope.call.workflow}". Register the workflow with the worker, or let a worker that serves it take its runs.`,
      retry: false,
    },
  },
});

/**
 * A worker without workflows: it registers none and refuses a workflow call.
 *
 * @example
 * ```ts
 * import { noWorkflows } from "@strait/ts/worker"
 *
 * const layer = noWorkflows
 * ```
 */
export const noWorkflows: Layer.Layer<WorkflowCalls> = Layer.succeed(
  WorkflowCalls,
  WorkflowCalls.of({
    definitions: [],
    codeVersion: "",
    registered: () => Effect.void,
    run: (scope) => Effect.succeed(refuseWorkflowCall(scope)),
  })
);
