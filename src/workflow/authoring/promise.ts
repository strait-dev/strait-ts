/**
 * The Promise API of workflows: the edge where customer code, written with Promises, meets the Effect core. It is
 * a thin wrapper of the step engine, and the one place under `src/workflow` that may use Promises, as
 * `tsconfig.json` says.
 *
 * @module
 */
import type { Context } from "effect";
import { Cause, Deferred, Effect, Exit, Result } from "effect";
import { RunningCode } from "../../running-code";
import type { Branch, CoreServices, StepCode } from "../core/branch";
import type { WorkflowCode } from "../core/call";
import type { StepUse } from "../core/state";
import type { WorkflowFailure } from "../errors";
import { isThrown, Thrown } from "../thrown";
import type { AnyDeclaredError } from "./declared";
import type { BranchCode, Engine, EngineError } from "./engine";
import {
  asCodeFailure,
  checkDefinition,
  labeled,
  makeEngine,
  registerCode,
} from "./engine";
import type {
  BranchFunction,
  CallerType,
  Step,
  StepInfo,
  WorkflowDefinition,
  WorkflowOptions,
} from "./types";
import { WorkflowError } from "./workflow-error";

export { workflowCode } from "./engine";

/** Runs a function of the code as an effect; what it throws is a failure. */
const codeOf = <A>(
  fn: (signal: AbortSignal) => A | PromiseLike<A>
): Effect.Effect<A, WorkflowFailure | Thrown> =>
  Effect.tryPromise({
    try: (signal) => Promise.resolve().then(() => fn(signal)),
    catch: (thrown) => new Thrown({ thrown }),
  }).pipe(
    Effect.catchTag("StraitThrown", (thrown) => asCodeFailure(thrown.thrown))
  );

/** The code of a run step or a cleanup: the function of the customer, given the info of its try and its signal. */
const stepCodeOf = (fn: unknown): StepCode | undefined =>
  typeof fn === "function"
    ? (info) =>
        Effect.flatMap(RunningCode, (running) =>
          codeOf((signal) => {
            // Canceled in the moment before it started: the code must not start, and nobody reads what this gives.
            if (signal.aborted) {
              return;
            }
            const code = Promise.resolve(
              (fn as (info: StepInfo) => unknown)({ ...info, signal })
            );
            running.track(code);
            return code;
          })
        )
    : undefined;

const ignore = () => undefined;

/**
 * The promise of a step. It says when the code asks for its result: `await`, `return` from an `async` function and
 * the functions of `Promise` all call `then` on a promise that is not a plain one.
 */
class StepPromise<A> extends Promise<A> {
  /** What `then`, `catch` and `finally` give is a plain promise. */
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  /** Called when the code asks for the result. */
  onAwaited: (() => void) | undefined;

  // biome-ignore lint/suspicious/noThenProperty: it is a promise, and `then` is how its result is asked for
  override then<B = A, C = never>(
    onValue?: ((value: A) => B | PromiseLike<B>) | null,
    onError?: ((error: unknown) => C | PromiseLike<C>) | null
  ): Promise<B | C> {
    this.onAwaited?.();
    return super.then(onValue, onError);
  }
}

/**
 * The promise of a step, which marks its use as awaited when the code asks for the result. Until then a failure is no
 * unhandled rejection, which would end the process: the run fails and names the step when its code ends without asking.
 */
const promiseOf = <A>(
  use: StepUse,
  start: (resolve: (value: A) => void, reject: (error: unknown) => void) => void
): Promise<A> => {
  const promise = new StepPromise<A>(start);
  promise.then(undefined, ignore);
  // Only now: the line above is not the code.
  promise.onAwaited = () => {
    use.awaited = true;
  };
  return promise;
};

/** What the code gets for a step that failed: its error, or the fault of the SDK. */
const rejectionOf = (cause: Cause.Cause<EngineError>): unknown => {
  const error = Cause.findError(cause);
  if (Result.isFailure(error)) {
    return new WorkflowError(`the SDK failed: ${String(Cause.squash(cause))}`);
  }
  return isThrown(error.success) ? error.success.thrown : error.success;
};

/** The `step` object of one branch: each method runs the effect of the engine and settles a Promise with its end. */
const makeStep = (
  branch: Branch,
  context: Context.Context<CoreServices>,
  errors: readonly AnyDeclaredError[]
): Step => {
  const engine: Engine = makeEngine(branch, errors);

  const settle = <A>(
    kind: string,
    name: string,
    effect: Effect.Effect<A, EngineError, CoreServices>
  ): Promise<A> => {
    const use = branch.state.use(branch, kind, name, false);
    return promiseOf<A>(use, (resolve, reject) => {
      // When the branch stops, the step ends without settling: the code of the branch is left where it is.
      const stopped = Deferred.await(branch.stop).pipe(
        Effect.andThen(Effect.interrupt)
      );
      const fiber = Effect.runForkWith(context)(
        Effect.raceFirst(effect, stopped)
      );
      branch.state.fibers.add(fiber);
      fiber.addObserver((exit) => {
        branch.state.fibers.delete(fiber);
        if (Exit.isSuccess(exit)) {
          use.state = "worked";
          resolve(exit.value);
        } else if (!Cause.hasInterruptsOnly(exit.cause)) {
          use.state = "failed";
          reject(rejectionOf(exit.cause));
        }
      });
    });
  };

  const branchCode =
    (fn: BranchFunction): BranchCode =>
    (child) =>
      codeOf(() => fn(makeStep(child, context, errors)));

  const step: Step = {
    all: (name, branches, options) =>
      settle(
        "all",
        name,
        engine.all(name, labeled(branches, branchCode), options)
      ) as never,
    defer: (name, cleanup) =>
      settle("defer", name, engine.defer(name, stepCodeOf(cleanup))),
    invoke: (name, target, input, options) =>
      settle(
        "invoke",
        name,
        engine.invoke(name, target, input, options)
      ) as never,
    patched: (id) => settle("patched", id, engine.patched(id)),
    race: (name, branches) =>
      settle(
        "race",
        name,
        engine.race(name, labeled(branches, branchCode))
      ) as never,
    run: ((name: string, fn: unknown, options?: Parameters<Engine["run"]>[2]) =>
      settle(
        "run",
        name,
        engine.run(name, stepCodeOf(fn), options)
      )) as Step["run"],
    select: (name, waits) =>
      settle("select", name, engine.select(name, waits)) as never,
    sleep: (name, duration) =>
      settle("sleep", name, engine.sleep(name, duration)),
    sleepUntil: (name, time) =>
      settle("sleepUntil", name, engine.sleepUntil(name, time)),
    waitForEvent: ((
      name: string,
      wait: Parameters<Engine["waitForEvent"]>[1]
    ) =>
      settle(
        "waitForEvent",
        name,
        engine.waitForEvent(name, wait)
      )) as Step["waitForEvent"],
  };
  return step;
};

/** The code of a workflow written with Promises, as the core runs it. */
const promiseCode =
  <Input, Output>(
    handler: (input: Input, step: Step) => Output | PromiseLike<Output>,
    errors: readonly AnyDeclaredError[]
  ): WorkflowCode =>
  (input, root) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<CoreServices>();
      const step = makeStep(root, context, errors);
      return yield* codeOf(() => handler(input as Input, step));
    });

/**
 * Defines a workflow: a function that calls steps. Its `name` is its slug in Strait, as a job's `slug` is. Strait runs
 * it as many times as the run needs; each time, the steps that are saved return their saved result at once, so the
 * function must call the same steps in the same order for the same journal.
 *
 * `input` and `output` are optional schemas, an Effect Schema or any Standard Schema, and give the types of the input
 * and the output. The input is checked at the start of each call, before any step: one that does not fit ends the
 * run with `strait.invalid_input`, which names the field. The output is checked before the run completes: one that
 * does not fit ends it with `strait.invalid_output`. Neither is tried again.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineWorkflow } from "@strait/ts";
 *
 * export const welcome = defineWorkflow(
 *   { name: "welcome", input: Schema.Struct({ userId: Schema.String }), output: Schema.Struct({ sent: Schema.Boolean }) },
 *   async (input, step) => {
 *     const user = await step.run("load-user", () => ({ id: input.userId, email: "a@example.com" }));
 *     await step.sleep("wait-a-day", "1d");
 *     await step.run("send-tips", () => `sent to ${user.email}`);
 *     return { sent: true };
 *   }
 * );
 * ```
 */
export const defineWorkflow = <
  Input,
  Output,
  const Errors extends readonly AnyDeclaredError[] = readonly [],
  InputSchema = undefined,
  OutputSchema = undefined,
>(
  options: WorkflowOptions<Errors, Input, Output> & {
    readonly input?: InputSchema;
    readonly output?: OutputSchema;
  },
  handler: (input: Input, step: Step) => Output | PromiseLike<Output>
): WorkflowDefinition<
  CallerType<InputSchema, Input>,
  CallerType<OutputSchema, Awaited<Output>>,
  Errors
> => {
  const errors = checkDefinition(options) as Errors;
  const definition: WorkflowDefinition<
    CallerType<InputSchema, Input>,
    CallerType<OutputSchema, Awaited<Output>>,
    Errors
  > = {
    name: options.name,
    errors,
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.output === undefined ? {} : { output: options.output }),
  };
  registerCode(definition, promiseCode(handler, errors));
  return definition;
};
