/**
 * The error of a workflow as customer code sees it, in both API flavors. It is one of the places under
 * `src/workflow` that may extend `Error`, as `tsconfig.json` says.
 *
 * @module
 */
import type { WorkflowFailure } from "../errors";

/**
 * The error of a workflow as its code sees it: a step whose last try failed, a child run that failed, or a rule of
 * the SDK the code broke. `type` is the stable code of the error: the type the step gave it, or one of Strait's, such
 * as `strait.invalid_step`, `strait.not_json` or `strait.value_too_large`. `step` is the key of the failed step.
 * The declared errors of `defineError` are workflow errors too.
 *
 * @example
 * ```ts
 * import { defineWorkflow, WorkflowError } from "@strait/ts";
 *
 * export const careful = defineWorkflow({ name: "careful" }, async (_input: unknown, step) => {
 *   try {
 *     return await step.run("charge", () => 1);
 *   } catch (error) {
 *     if (error instanceof WorkflowError && error.type === "strait.not_json") {
 *       return 0;
 *     }
 *     throw error;
 *   }
 * });
 * ```
 */
export class WorkflowError extends Error {
  static {
    // The tag of an error that is not declared, on the prototype: a declared error has its type as its own `_tag`.
    // The class type does not name it, so a union of a WorkflowError with other tagged errors still narrows by tag;
    // the Effect API types it as `UndeclaredError`.
    Object.defineProperty(WorkflowError.prototype, "_tag", {
      value: "WorkflowError",
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }

  override readonly name: string = "WorkflowError";
  /** The stable code of the error, when it has one. */
  readonly type: string | undefined;
  /** The data of the error, as JSON. */
  readonly data: unknown;
  /** `false` when Strait must not try the step or the run again. */
  readonly retry: boolean | undefined;
  /** The key of the failed step whose saved error this is. */
  readonly step: string | undefined;
  /** The run that an invoke started, when this is the error of that run. */
  readonly childRunId: string | undefined;

  constructor(
    message: string,
    options: {
      readonly type?: string | undefined;
      readonly data?: unknown;
      readonly retry?: boolean | undefined;
      readonly step?: string | undefined;
      readonly childRunId?: string | undefined;
    } = {}
  ) {
    super(message);
    this.type = options.type;
    this.data = options.data;
    this.retry = options.retry;
    this.step = options.step;
    this.childRunId = options.childRunId;
  }
}

/** The error the code sees for a failure of the core. @internal */
export const publicError = (failure: WorkflowFailure): WorkflowError =>
  new WorkflowError(failure.message, {
    type: failure.type,
    data: failure.data,
    retry: failure.retry,
    step: failure.step,
    childRunId: failure.childRunId,
  });

/** Sets where a workflow error came from: the key of its step and the run of its child. @internal */
export const withOrigin = <E extends WorkflowError>(
  error: E,
  step: string | undefined,
  childRunId: string | undefined
): E => {
  Object.defineProperty(error, "step", { value: step, enumerable: true });
  Object.defineProperty(error, "childRunId", {
    value: childRunId,
    enumerable: true,
  });
  return error;
};
