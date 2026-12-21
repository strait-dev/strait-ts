/**
 * The Promise API of workflows: the edge where customer code, written with Promises, meets the Effect core. It is
 * the one place under `src/workflow` that may use Promises and `Error`, as `tsconfig.json` says.
 *
 * @module
 */
import type { Context } from "effect";
import { Cause, Deferred, Effect, Exit, Result } from "effect";
import type { Branch, CoreServices, StepCode } from "../core/branch";
import { keyOf, resultOf, runStep, waitStep } from "../core/branch";
import type { WorkflowCode } from "../core/call";
import type { Control } from "../core/control";
import { isControl } from "../core/control";
import { checkGroup, raceResult, runGroup } from "../core/groups";
import { errorFromBody, invalidStep, WorkflowFailure } from "../errors";
import { toJson } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { validName } from "../protocol/key";
import type { WaitBody } from "../protocol/wire";
import { Thrown } from "../thrown";
import { durationMs } from "./duration";
import { checkResult } from "./schema";
import type {
  Branches,
  BranchFunction,
  Duration,
  RunOptions,
  StandardSchema,
  Step,
  StepInfo,
  WorkflowDefinition,
  WorkflowOptions,
} from "./types";

/**
 * The error of a workflow as its code sees it: a step whose last try failed, or a rule of the SDK the code broke.
 * `type` is the stable code of the error: the type the step gave it, or one of Strait's, such as
 * `strait.invalid_step`, `strait.not_json` or `strait.value_too_large`. `step` is the key of the failed step.
 *
 * @example
 * ```ts
 * import { defineWorkflow, WorkflowError } from "@strait/ts";
 *
 * export const careful = defineWorkflow({ name: "careful" }, async (_input: unknown, step) => {
 *   try {
 *     return await step.run("charge", () => 1);
 *   } catch (error) {
 *     if (error instanceof WorkflowError && error.type === "card_declined") {
 *       return 0;
 *     }
 *     throw error;
 *   }
 * });
 * ```
 */
export class WorkflowError extends Error {
  override readonly name = "WorkflowError";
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

/** The error the code sees for a failure of the core. */
const publicError = (failure: WorkflowFailure): WorkflowError =>
  new WorkflowError(failure.message, {
    type: failure.type,
    data: failure.data,
    retry: failure.retry,
    step: failure.step,
    childRunId: failure.childRunId,
  });

/** What the core gets for a value the code threw. */
const failureOf = (thrown: unknown): WorkflowFailure | Thrown => {
  if (thrown instanceof WorkflowError) {
    return new WorkflowFailure({
      message: thrown.message,
      ...(thrown.type === undefined ? {} : { type: thrown.type }),
      ...(thrown.data === undefined ? {} : { data: thrown.data }),
      ...(thrown.retry === undefined ? {} : { retry: thrown.retry }),
      ...(thrown.step === undefined ? {} : { step: thrown.step }),
      ...(thrown.childRunId === undefined
        ? {}
        : { childRunId: thrown.childRunId }),
    });
  }
  return new Thrown({ thrown });
};

/** Runs a function of the code as an effect; what it throws is a failure. */
const codeOf = <A>(
  fn: (signal: AbortSignal) => A | PromiseLike<A>
): Effect.Effect<A, WorkflowFailure | Thrown> =>
  Effect.tryPromise({
    try: (signal) => Promise.resolve().then(() => fn(signal)),
    catch: failureOf,
  });

const never = <A>(): Promise<A> => new Promise<A>(() => undefined);

/** The `step` object of one branch. */
const makeStep = (
  branch: Branch,
  context: Context.Context<CoreServices>
): Step => {
  const settle = <A>(
    effect: Effect.Effect<A, WorkflowFailure | Control, CoreServices>
  ): Promise<A> =>
    new Promise<A>((resolve, reject) => {
      const fiber = Effect.runForkWith(context)(effect);
      branch.state.fibers.add(fiber);
      fiber.addObserver((exit) => {
        branch.state.fibers.delete(fiber);
        if (Exit.isSuccess(exit)) {
          resolve(exit.value);
          return;
        }
        const error = Cause.findError(exit.cause);
        if (Result.isSuccess(error)) {
          if (isControl(error.success)) {
            // The branch ends here: its code is left where it is, and this promise never settles.
            Deferred.doneUnsafe(branch.stop, Effect.succeed(error.success));
            return;
          }
          reject(publicError(error.success));
          return;
        }
        if (!Cause.hasInterruptsOnly(exit.cause)) {
          reject(
            new WorkflowError(
              `the SDK failed: ${String(Cause.squash(exit.cause))}`
            )
          );
        }
      });
    });

  /** One step of the code: the checks, the counter, then the work, while the branch is busy with it. */
  const call = <A>(
    kind: string,
    name: string,
    group: boolean,
    check: () => WorkflowFailure | undefined,
    work: (
      id: StepId
    ) => Effect.Effect<A, WorkflowFailure | Control, CoreServices>
  ): Promise<A> => {
    if (branch.stopped) {
      return never();
    }
    const mistake = branch.refuse(kind, name);
    const refused = mistake === undefined ? check() : invalidStep(mistake);
    if (refused !== undefined) {
      return Promise.reject(publicError(refused));
    }
    const id = branch.next(name);
    if (group) {
      branch.openGroup = name;
    } else {
      branch.busy = name;
    }
    const stopped = Deferred.await(branch.stop).pipe(
      Effect.flatMap((control) => Effect.fail(control))
    );
    return settle(
      Effect.raceFirst(work(id), stopped).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (group) {
              branch.openGroup = undefined;
            } else {
              branch.busy = undefined;
            }
          })
        )
      )
    );
  };

  const branchCode = (fn: BranchFunction) => (child: Branch) =>
    codeOf(() => fn(makeStep(child, context)));

  const run = (
    name: string,
    fn: (info: StepInfo) => unknown,
    options?: RunOptions & {
      readonly schema?: StandardSchema<unknown, unknown>;
    }
  ): Promise<unknown> =>
    call(
      "run",
      name,
      false,
      () => undefined,
      (id) =>
        Effect.gen(function* () {
          const schema = options?.schema;
          const code: StepCode = (info) =>
            codeOf((signal) => fn({ ...info, signal })).pipe(
              Effect.tap((result) => {
                const json = toJson(result);
                return schema === undefined || Result.isFailure(json)
                  ? Effect.void
                  : checkResult(schema, json.success, undefined);
              })
            );
          const row = yield* runStep(branch, id, "run", code, {
            retry: options?.retry,
          });
          const value = yield* resultOf(branch, id, row);
          if (schema === undefined) {
            return value;
          }
          return yield* checkResult(schema, value, yield* keyOf(id));
        })
    );

  const sleep = (name: string, duration: Duration): Promise<void> => {
    const ms = durationMs(duration, `The duration of the sleep "${name}"`);
    return call(
      "sleep",
      name,
      false,
      () => (Result.isFailure(ms) ? ms.failure : undefined),
      (id) => {
        const wait: WaitBody = { ms: Result.isSuccess(ms) ? ms.success : 0 };
        return waitStep(branch, id, "sleep", Effect.succeed(wait)).pipe(
          Effect.flatMap((row) =>
            row.state === "failed"
              ? keyOf(id).pipe(
                  Effect.flatMap((key) =>
                    Effect.fail(errorFromBody(row.error, key))
                  )
                )
              : Effect.void
          )
        );
      }
    );
  };

  const race = (name: string, branches: Branches): Promise<unknown> => {
    const entries: ReadonlyArray<readonly [string, BranchFunction]> =
      Array.isArray(branches)
        ? branches.map(
            (fn: BranchFunction, index: number) => [String(index), fn] as const
          )
        : Object.entries(branches as Readonly<Record<string, BranchFunction>>);
    return call(
      "race",
      name,
      true,
      () =>
        checkGroup(
          branch,
          name,
          entries.map(([label]) => label)
        ),
      (id) =>
        runGroup(
          branch,
          id,
          entries.map(([label, fn]) => ({ label, code: branchCode(fn) })),
          { kind: "race", failFast: false }
        ).pipe(Effect.flatMap((end) => raceResult(branch, id, end)))
    );
  };

  return { run, sleep, race } as Step;
};

/** The code of a workflow written with Promises, as the core runs it. */
const promiseCode =
  <Input, Output>(
    handler: (input: Input, step: Step) => Output | PromiseLike<Output>
  ): WorkflowCode =>
  (input, root) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<CoreServices>();
      const step = makeStep(root, context);
      return yield* codeOf(() => handler(input as Input, step));
    });

const codes = new WeakMap<object, WorkflowCode>();

/**
 * Defines a workflow: a function that calls steps. Strait runs it as many times as the run needs; each time, the
 * steps that are saved return their saved result at once, so the function must call the same steps in the same order
 * for the same journal.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 *
 * export const welcome = defineWorkflow({ name: "welcome" }, async (input: { userId: string }, step) => {
 *   const user = await step.run("load-user", () => ({ id: input.userId, email: "a@example.com" }));
 *   await step.sleep("wait-a-day", "1d");
 *   await step.run("send-tips", () => `sent to ${user.email}`);
 *   return { sent: true };
 * });
 * ```
 */
export const defineWorkflow = <Input, Output>(
  options: WorkflowOptions,
  handler: (input: Input, step: Step) => Output | PromiseLike<Output>
): WorkflowDefinition<Input, Awaited<Output>> => {
  if (!validName(options.name)) {
    throw new WorkflowError(
      `The workflow name ${String(JSON.stringify(options.name))} is not valid: a name has 1 to 255 characters and no control characters.`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  const definition: WorkflowDefinition<Input, Awaited<Output>> = {
    name: options.name,
    handler: handler as (
      input: Input,
      step: Step
    ) => Awaited<Output> | PromiseLike<Awaited<Output>>,
  };
  codes.set(definition, promiseCode(handler));
  return definition;
};

/**
 * The code of a workflow that {@link defineWorkflow} made, as the core runs it.
 *
 * @internal
 */
export const workflowCode = (
  definition: WorkflowDefinition<never, unknown>
): WorkflowCode => {
  const code = codes.get(definition);
  if (code === undefined) {
    throw new WorkflowError("This workflow was not made by defineWorkflow.", {
      type: "strait.invalid_step",
    });
  }
  return code;
};
