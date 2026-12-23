/**
 * The Effect API of workflows, `@strait/ts/effect`: the step engine with each step as an `Effect`. The code of a
 * workflow is an effect; its failures are its errors, a declared error with its type and data.
 *
 * Each step captures the services its code needs when it starts and gives them to that code, so the engine, which
 * needs only the services of the core, runs the customer's effects with the customer's services.
 *
 * @module
 */
import type { Context, Option } from "effect";
import { Effect, Exit } from "effect";
import type { Caller } from "../../client/caller";
import { atCaller, callerOf } from "../../client/caller";
import type { AnySchema, InstanceOf, Readable } from "../../definition/carried";
import type {
  Checked,
  CodeResult,
  Declared,
  JsonType,
  OutputType,
  Returned,
} from "../../definition/output";
import { workflowSettingsOf } from "../../definition/settings";
import type {
  Branch,
  CodeFailure,
  CoreServices,
  StepCode,
} from "../core/branch";
import type { WorkflowCode } from "../core/call";
import { isThrown } from "../thrown";
import type { AnyDeclaredError } from "./declared";
import type {
  EffectBranches,
  EffectBranchFunction,
  EffectStep,
  EffectStepCode,
  UndeclaredError,
} from "./effect-types";
import type { BranchCode, EngineError, LabeledBranches } from "./engine";
import {
  asCodeFailure,
  checkDefinition,
  contextOf,
  labeled,
  makeEngine,
  registerCode,
} from "./engine";
import type {
  EventWaitOptions,
  WorkflowContext,
  WorkflowDefinition,
  WorkflowInput,
  WorkflowOptions,
} from "./types";

/** An effect of the customer, with its services, as the core runs it: what it fails with is the error of the code. */
const asCode = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  context: Context.Context<R>
): Effect.Effect<A, CodeFailure> =>
  effect.pipe(
    Effect.provideContext(context),
    Effect.catch((error: E) => asCodeFailure(error))
  );

/** The code of a run step or a cleanup: the effect of the customer, or the function that gives it. */
const stepCodeOf = <A, E, R>(
  code: EffectStepCode<A, E, R>,
  context: Context.Context<R>
): StepCode | undefined => {
  if (Effect.isEffect(code)) {
    return () => asCode(code, context);
  }
  if (typeof code === "function") {
    return (info) =>
      Effect.suspend(() =>
        asCode(
          code({
            key: info.key,
            idempotencyKey: info.idempotencyKey,
            attempt: info.attempt,
          }),
          context
        )
      );
  }
  return undefined;
};

/**
 * The `step` of one branch in the Effect API. `core` holds the services of the core, which the engine needs and the
 * customer does not see.
 */
const makeEffectStep = (
  branch: Branch,
  errors: readonly AnyDeclaredError[],
  core: Context.Context<CoreServices>
): EffectStep => {
  const engine = makeEngine(branch, errors);

  /**
   * The effect of the engine as the code gets it: the value a branch failed with is failed with again. A workflow
   * error of the engine is an `UndeclaredError` (its prototype tags it) or a declared error of the code, which its
   * own types add.
   */
  const forCode = <A, F>(
    kind: string,
    name: string,
    caller: Caller,
    effect: Effect.Effect<A, EngineError, CoreServices>
  ): Effect.Effect<A, UndeclaredError | F> =>
    Effect.suspend(() => {
      // A step that runs is waited for by its fiber: it is lost only when the code ends before that fiber.
      const use = branch.state.use(branch, kind, name, true);
      return effect.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() =>
            branch.state.usedStep(
              use,
              Exit.isSuccess(exit) ? "worked" : "failed"
            )
          )
        )
      );
    }).pipe(
      Effect.provideContext(core),
      Effect.mapError(
        (error) =>
          // The stack of an error the SDK made starts at the line that called the step.
          (isThrown(error) ? error.thrown : atCaller(error, caller)) as
            | UndeclaredError
            | F
      )
    );

  const branchesOf = <R>(
    branches: EffectBranches,
    context: Context.Context<R>
  ): LabeledBranches =>
    labeled(
      branches,
      (fn: EffectBranchFunction): BranchCode =>
        (child) =>
          Effect.suspend(() =>
            // A branch may fail with anything and need any service: its failure is the error of the branch, and its
            // services are those the group captured.
            // @effect-diagnostics-next-line anyUnknownInErrorContext:off
            asCode(fn(makeEffectStep(child, errors, core)), context as never)
          )
    );

  const step: EffectStep = {
    all: (name, branches, options) => {
      const caller = callerOf(step.all);
      return Effect.gen(function* () {
        const context = yield* Effect.context<never>();
        return yield* forCode<unknown, never>(
          "all",
          name,
          caller,
          engine.all(name, branchesOf(branches, context), options)
        );
      }) as never;
    },
    defer: <E, R>(name: string, cleanup: EffectStepCode<unknown, E, R>) => {
      const caller = callerOf(step.defer);
      return Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        return yield* forCode<void, never>(
          "defer",
          name,
          caller,
          engine.defer(name, stepCodeOf(cleanup, context))
        );
      });
    },
    invoke: (name, target, input, options) =>
      forCode<unknown, never>(
        "invoke",
        name,
        callerOf(step.invoke),
        engine.invoke(name, target, input, options)
      ) as never,
    patched: (id) =>
      forCode<boolean, never>(
        "patched",
        id,
        callerOf(step.patched),
        engine.patched(id)
      ),
    race: (name, branches) => {
      const caller = callerOf(step.race);
      return Effect.gen(function* () {
        const context = yield* Effect.context<never>();
        return yield* forCode<unknown, never>(
          "race",
          name,
          caller,
          engine.race(name, branchesOf(branches, context))
        );
      }) as never;
    },
    run: (<A, E, R>(
      name: string,
      code: EffectStepCode<A, E, R>,
      options?: Parameters<typeof engine.run>[2]
    ) => {
      const caller = callerOf(step.run);
      return Effect.gen(function* () {
        const context = yield* Effect.context<R>();
        return yield* forCode<unknown, never>(
          "run",
          name,
          caller,
          engine.run(name, stepCodeOf(code, context), options)
        );
      });
    }) as EffectStep["run"],
    select: (name, waits) =>
      forCode<unknown, never>(
        "select",
        name,
        callerOf(step.select),
        engine.select(name, waits as Parameters<typeof engine.select>[1])
      ) as never,
    sleep: (name, duration) =>
      forCode<void, never>(
        "sleep",
        name,
        callerOf(step.sleep),
        engine.sleep(name, duration)
      ),
    sleepUntil: (name, time) =>
      forCode<void, never>(
        "sleepUntil",
        name,
        callerOf(step.sleepUntil),
        engine.sleepUntil(name, time)
      ),
    waitForEvent: ((
      name: string,
      wait: Parameters<typeof engine.waitForEvent>[1],
      options?: EventWaitOptions
    ) =>
      forCode<Option.Option<unknown>, never>(
        "waitForEvent",
        name,
        callerOf(step.waitForEvent),
        engine.waitForEvent(name, wait, options)
      )) as EffectStep["waitForEvent"],
  };
  return step;
};

/** The code of a workflow written with Effect, as the core runs it. */
const effectCode =
  <Input, Output, E>(
    handler: (
      input: Input,
      step: EffectStep,
      ctx: WorkflowContext
    ) => Effect.Effect<Output, E>,
    errors: readonly AnyDeclaredError[]
  ): WorkflowCode =>
  (input, root) =>
    Effect.gen(function* () {
      const core = yield* Effect.context<CoreServices>();
      return yield* asCode(
        Effect.suspend(() =>
          handler(
            input as Input,
            makeEffectStep(root, errors, core),
            contextOf(root)
          )
        ),
        core
      );
    });

/**
 * Defines a workflow whose code is an `Effect`. Its `slug` names it in Strait. It is the same
 * workflow as one of the Promise API: `serve()`, `createWorker()` and `step.invoke` take either. The effect must need
 * no service: provide them inside, with `Effect.provide`.
 *
 * The code fails with the errors of `errors` and those of the SDK. Any other failure does not compile: declare it with
 * `defineError`, catch it, or end with `Effect.orDie` when nobody can handle it.
 *
 * `input` and `output` are optional schemas, an Effect Schema or any Standard Schema, and give the types of the input
 * and the output. The input is checked at the start of each call, before any step: one that does not fit ends the
 * run with `strait.invalid_input`, which names the field. The output is checked before the run completes: one that
 * does not fit ends it with `strait.invalid_output`. Neither is tried again.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { defineError, defineWorkflow } from "@strait/ts/effect";
 *
 * const CardDeclined = defineError("card_declined", { data: Schema.Struct({ code: Schema.String }), retry: false });
 *
 * export const charge = defineWorkflow(
 *   { slug: "charge", input: Schema.Struct({ total: Schema.Number }), errors: [CardDeclined] },
 *   (order, step) =>
 *     Effect.gen(function* () {
 *       const score = yield* step.run("score", Effect.succeed(0.2));
 *       if (score > 0.9) {
 *         return yield* Effect.fail(new CardDeclined({ code: "fraud" }));
 *       }
 *       yield* step.sleep("cool-off", "10m");
 *       return yield* step.run("charge", (info) => Effect.succeed({ total: order.total, key: info.idempotencyKey }));
 *     })
 * );
 * ```
 */
export const defineWorkflow = <
  const Slug extends string,
  Input,
  R extends CodeResult,
  E,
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
    step: EffectStep,
    ctx: WorkflowContext
  ) => Effect.Effect<
    Checked<R, Returned<Out>>,
    Declared<E, InstanceOf<Errors> | UndeclaredError>
  >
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
  registerCode(definition, effectCode(handler, errors));
  return definition;
};
