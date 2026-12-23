/**
 * The Promise API of workflows: the edge where customer code, written with Promises, meets the Effect core. It is
 * a thin wrapper of the step engine, and the one place under `src/workflow` that may use Promises, as
 * `tsconfig.json` says.
 *
 * @module
 */
import type { Context } from "effect";
import { Cause, Deferred, Effect, Exit, Option, Result } from "effect";
import type { Caller } from "../../client/caller";
import { atCaller, callerOf } from "../../client/caller";
import type { AnySchema, Readable } from "../../definition/carried";
import type {
  CodeResult,
  JsonType,
  OrPromise,
  OutputType,
  Returned,
} from "../../definition/output";
import { workflowSettingsOf } from "../../definition/settings";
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
  contextOf,
  labeled,
  makeEngine,
  registerCode,
} from "./engine";
import type {
  BranchFunction,
  EventWaitOptions,
  Step,
  StepInfo,
  WorkflowContext,
  WorkflowDefinition,
  WorkflowInput,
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

/**
 * What the code gets for a step that failed: its error, or the fault of the SDK. The stack of an error the SDK made
 * starts at the line that called the step; what the code itself threw in a branch is left as it is.
 */
const rejectionOf = (
  cause: Cause.Cause<EngineError>,
  caller: Caller
): unknown => {
  const error = Cause.findError(cause);
  if (Result.isFailure(error)) {
    return atCaller(
      new WorkflowError(`the SDK failed: ${String(Cause.squash(cause))}`),
      caller
    );
  }
  return isThrown(error.success)
    ? error.success.thrown
    : atCaller(error.success, caller);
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
    caller: Caller,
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
          reject(rejectionOf(exit.cause, caller));
        }
      });
    });
  };

  const branchCode =
    (fn: BranchFunction): BranchCode =>
    (child) =>
      codeOf(() => fn(makeStep(child, context, errors)));

  // Each method notes its caller itself: Bun takes a function that returns a call off the stack.
  const step: Step = {
    all: (name, branches, options) =>
      settle(
        "all",
        name,
        callerOf(step.all),
        engine.all(name, labeled(branches, branchCode), options)
      ) as never,
    defer: (name, cleanup) =>
      settle(
        "defer",
        name,
        callerOf(step.defer),
        engine.defer(name, stepCodeOf(cleanup))
      ),
    invoke: (name, target, input, options) =>
      settle(
        "invoke",
        name,
        callerOf(step.invoke),
        engine.invoke(name, target, input, options)
      ) as never,
    patched: (id) =>
      settle("patched", id, callerOf(step.patched), engine.patched(id)),
    race: (name, branches) =>
      settle(
        "race",
        name,
        callerOf(step.race),
        engine.race(name, labeled(branches, branchCode))
      ) as never,
    run: ((name: string, fn: unknown, options?: Parameters<Engine["run"]>[2]) =>
      settle(
        "run",
        name,
        callerOf(step.run),
        engine.run(name, stepCodeOf(fn), options)
      )) as Step["run"],
    select: (name, waits) =>
      settle(
        "select",
        name,
        callerOf(step.select),
        engine.select(name, waits as Parameters<Engine["select"]>[1])
      ) as never,
    sleep: (name, duration) =>
      settle("sleep", name, callerOf(step.sleep), engine.sleep(name, duration)),
    sleepUntil: (name, time) =>
      settle(
        "sleepUntil",
        name,
        callerOf(step.sleepUntil),
        engine.sleepUntil(name, time)
      ),
    waitForEvent: ((
      name: string,
      wait: Parameters<Engine["waitForEvent"]>[1],
      options?: EventWaitOptions
    ) =>
      settle(
        "waitForEvent",
        name,
        callerOf(step.waitForEvent),
        Effect.map(engine.waitForEvent(name, wait, options), Option.getOrNull)
      )) as Step["waitForEvent"],
  };
  return step;
};

/** The code of a workflow written with Promises, as the core runs it. */
const promiseCode =
  <Input, Output>(
    handler: (
      input: Input,
      step: Step,
      ctx: WorkflowContext
    ) => Output | PromiseLike<Output>,
    errors: readonly AnyDeclaredError[]
  ): WorkflowCode =>
  (input, root) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<CoreServices>();
      const step = makeStep(root, context, errors);
      return yield* codeOf(() =>
        handler(input as Input, step, contextOf(root))
      );
    });

/**
 * Defines a workflow: a function that calls steps. Its `slug` names it in Strait. Strait runs
 * it as many times as the run needs; each time, the steps that are saved return their saved result at once, so the
 * function must call the same steps in the same order for the same journal. `ctx` has the id and the idempotency key of
 * the run, which never change.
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
 *   { slug: "welcome", input: Schema.Struct({ userId: Schema.String }), output: Schema.Struct({ sent: Schema.Boolean }) },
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
  const Slug extends string,
  Input,
  R extends CodeResult,
  In extends AnySchema | undefined = undefined,
  Out extends AnySchema | undefined = undefined,
  const Errors extends readonly AnyDeclaredError[] = readonly [],
>(
  options: WorkflowOptions<Slug, In, Out, Errors, WorkflowInput<In, Input>> & {
    readonly input?: AnySchema<Input>;
    readonly output?: Out & Readable<Out>;
  },
  handler: (
    input: Input,
    step: Step,
    ctx: WorkflowContext
  ) => OrPromise<R, Returned<Out>>
): WorkflowDefinition<
  Slug,
  WorkflowInput<In, Input>,
  OutputType<R, Out>,
  Errors,
  JsonType<R, Out>
> => {
  const errors = checkDefinition(options) as Errors;
  const definition: WorkflowDefinition<
    Slug,
    WorkflowInput<In, Input>,
    OutputType<R, Out>,
    Errors,
    JsonType<R, Out>
  > = {
    kind: "workflow",
    slug: options.slug,
    errors,
    settings: workflowSettingsOf(options, options.slug),
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.output === undefined ? {} : { output: options.output }),
  };
  registerCode(definition, promiseCode(handler, errors));
  return definition;
};
