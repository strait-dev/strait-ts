/**
 * The types of the Effect API of workflows, `@strait/ts/effect`: the same step names as the Promise API, each
 * returning an `Effect`. They are only exported from `@strait/ts/effect`, so no Effect type reaches `@strait/ts`.
 *
 * @module
 */
import type { Effect, Option } from "effect";
import type { SchemaInput } from "../../job/schema";
import type {
  AllOptions,
  Duration,
  EventWait,
  InputOf,
  InvokeOptions,
  InvokeTarget,
  Jsonified,
  OutputOf,
  RunOptions,
  SelectResult,
  SelectWait,
  StepInfo,
} from "./types";
import type { WorkflowError } from "./workflow-error";

/**
 * What a step of the Effect API gets for its try: the step key, its idempotency key and the number of the try. The
 * Effect API stops a step by interrupting it, so there is no signal.
 *
 * @example
 * ```ts
 * import type { EffectStepInfo } from "@strait/ts/effect";
 *
 * const describe = (info: EffectStepInfo) => `${info.key} try ${info.attempt}`;
 * ```
 */
export type EffectStepInfo = Omit<StepInfo, "signal">;

/**
 * The code of a run step or a cleanup in the Effect API: an effect, or a function of the info of the try that gives
 * one.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import type { EffectStepCode } from "@strait/ts/effect";
 *
 * const charge: EffectStepCode<string, never, never> = (info) => Effect.succeed(`charged with ${info.idempotencyKey}`);
 * ```
 */
export type EffectStepCode<A, E, R> =
  Effect.Effect<A, E, R> | ((info: EffectStepInfo) => Effect.Effect<A, E, R>);

/**
 * The function of one branch of a group in the Effect API: it gets a `step` of its own.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import type { EffectBranchFunction } from "@strait/ts/effect";
 *
 * const eu: EffectBranchFunction = (step) => step.run("call", (info) => Effect.succeed(info.attempt));
 * ```
 */
export type EffectBranchFunction = (
  step: EffectStep
  // @effect-diagnostics-next-line anyUnknownInErrorContext:off
) => Effect.Effect<unknown, unknown, unknown>;

/**
 * The branches of a group in the Effect API: a list, labeled `"0"`, `"1"`, ..., or an object, labeled by its keys.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import type { EffectBranches } from "@strait/ts/effect";
 *
 * const regions: EffectBranches = { eu: (step) => step.run("call", Effect.succeed(1)) };
 * ```
 */
export type EffectBranches =
  | readonly EffectBranchFunction[]
  | Readonly<Record<string, EffectBranchFunction>>;

type BranchEffect<F> = F extends (step: EffectStep) => infer X ? X : never;
type BranchValue<F> =
  BranchEffect<F> extends Effect.Effect<infer A, infer _E, infer _R>
    ? Jsonified<A>
    : never;
type BranchFailure<F> =
  BranchEffect<F> extends Effect.Effect<infer _A, infer E, infer _R>
    ? E
    : never;
type BranchServices<F> =
  BranchEffect<F> extends Effect.Effect<infer _A, infer _E, infer R>
    ? R
    : never;
type EachBranch<B extends EffectBranches> =
  B extends ReadonlyArray<infer F> ? F : B[keyof B];

/**
 * The value of `step.all` in the Effect API: the value of each branch, as a list for a list and as an object for an
 * object.
 *
 * @example
 * ```ts
 * import type { EffectAllResult, EffectStep } from "@strait/ts/effect";
 * import type { Effect } from "effect";
 *
 * type Both = EffectAllResult<{ a: (step: EffectStep) => Effect.Effect<number> }>; // { a: number }
 * ```
 */
export type EffectAllResult<B extends EffectBranches> = {
  -readonly [K in keyof B]: BranchValue<B[K]>;
};

/**
 * The value of `step.race` in the Effect API: the label of the branch that ended first, and its value.
 *
 * @example
 * ```ts
 * import type { EffectRaceResult, EffectStep } from "@strait/ts/effect";
 * import type { Effect } from "effect";
 *
 * type Fastest = EffectRaceResult<{ eu: (step: EffectStep) => Effect.Effect<number> }>; // { label: "eu"; value: number }
 * ```
 */
export type EffectRaceResult<B extends EffectBranches> =
  B extends ReadonlyArray<infer F>
    ? { readonly label: `${number}`; readonly value: BranchValue<F> }
    : {
        [K in keyof B & string]: {
          readonly label: K;
          readonly value: BranchValue<B[K]>;
        };
      }[keyof B & string];

/**
 * The failures of the branches of a group, besides the {@link UndeclaredError} of the group itself.
 *
 * @example
 * ```ts
 * import type { EffectBranchErrors, EffectStep } from "@strait/ts/effect";
 * import type { Effect } from "effect";
 *
 * type Failures = EffectBranchErrors<[(step: EffectStep) => Effect.Effect<number, "late">]>; // "late"
 * ```
 */
export type EffectBranchErrors<B extends EffectBranches> = BranchFailure<
  EachBranch<B>
>;

/**
 * The services the branches of a group need.
 *
 * @example
 * ```ts
 * import type { EffectBranchServices, EffectStep } from "@strait/ts/effect";
 * import type { Effect } from "effect";
 *
 * type Needs = EffectBranchServices<[(step: EffectStep) => Effect.Effect<number>]>; // never
 * ```
 */
export type EffectBranchServices<B extends EffectBranches> = BranchServices<
  EachBranch<B>
>;

/**
 * A {@link WorkflowError} that is not one of the declared errors, as the steps of the Effect API fail with it: its
 * `_tag` is `"WorkflowError"`, so `Effect.catchTag("WorkflowError", ...)` takes it. A declared error is a
 * `WorkflowError` too; with its own tag here, the errors of a workflow keep each declared error next to it, and
 * `Effect.catchTag` takes the type of each.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import type { EffectStep, UndeclaredError } from "@strait/ts/effect";
 *
 * const score = (step: EffectStep): Effect.Effect<number> =>
 *   step.run("score", Effect.succeed(1)).pipe(
 *     Effect.catchTag("WorkflowError", (error: UndeclaredError) => Effect.succeed(error.retry === false ? 0 : -1))
 *   );
 * ```
 */
export type UndeclaredError = WorkflowError & {
  readonly _tag: "WorkflowError";
};

/**
 * The declared errors that a step can fail with: those of `E` that are workflow errors. Any other failure of the code
 * of a step is saved as an undeclared error and comes back as a {@link WorkflowError}.
 *
 * @example
 * ```ts
 * import { defineError } from "@strait/ts/effect";
 * import type { DeclaredOf } from "@strait/ts/effect";
 *
 * const Timeout = defineError("timeout");
 * type Typed = DeclaredOf<InstanceType<typeof Timeout> | Error>; // the Timeout instance only
 * ```
 */
export type DeclaredOf<E> = Extract<E, WorkflowError>;

/**
 * The declared errors of an invoke target, as instances.
 *
 * @example
 * ```ts
 * import { defineError, defineWorkflow } from "@strait/ts/effect";
 * import type { TargetErrors } from "@strait/ts/effect";
 * import { Effect } from "effect";
 *
 * const Timeout = defineError("timeout");
 * const child = defineWorkflow({ name: "child", errors: [Timeout] }, () => Effect.succeed(1));
 * type Child = TargetErrors<typeof child>; // the Timeout instance
 * ```
 */
export type TargetErrors<T> = T extends {
  readonly errors: ReadonlyArray<infer C>;
}
  ? C extends abstract new (
      ...args: never[]
    ) => infer I
    ? I
    : never
  : never;

/**
 * The steps of a workflow in the Effect API: the same methods as the Promise API, each returning an `Effect`. A step
 * fails with an {@link UndeclaredError}, or with a declared error as its class, so `Effect.catchTag` takes
 * `"WorkflowError"` and the type of each declared error. Each branch of a group gets a `step` of its own.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { defineWorkflow } from "@strait/ts/effect";
 *
 * export const welcome = defineWorkflow({ name: "welcome" }, (input: { userId: string }, step) =>
 *   Effect.gen(function* () {
 *     const user = yield* step.run("load-user", Effect.succeed({ id: input.userId }));
 *     yield* step.sleep("wait-a-day", "1d");
 *     return user.id;
 *   })
 * );
 * ```
 */
export interface EffectStep {
  /** Runs the branches at the same time and gives the value of each. See the Promise `step.all`. */
  readonly all: <const B extends EffectBranches>(
    name: string,
    branches: B,
    options?: AllOptions
  ) => Effect.Effect<
    EffectAllResult<B>,
    UndeclaredError | EffectBranchErrors<B>,
    EffectBranchServices<B>
  >;
  /** Registers a cleanup of the run, run after the run ended, the last registered first. */
  readonly defer: <E, R>(
    name: string,
    cleanup: EffectStepCode<unknown, E, R>
  ) => Effect.Effect<void, UndeclaredError, R>;
  /** Starts a child run of a workflow or a job and gives its output, or fails with its error. */
  readonly invoke: <const T extends InvokeTarget>(
    name: string,
    target: T,
    input: InputOf<T>,
    options?: InvokeOptions
  ) => Effect.Effect<Jsonified<OutputOf<T>>, UndeclaredError | TargetErrors<T>>;
  /** Whether this run takes the new way of the change `id`. The answer never changes for a run. */
  readonly patched: (id: string) => Effect.Effect<boolean, UndeclaredError>;
  /** Runs the branches at the same time; the first that ends decides. */
  readonly race: <const B extends EffectBranches>(
    name: string,
    branches: B
  ) => Effect.Effect<
    EffectRaceResult<B>,
    UndeclaredError | EffectBranchErrors<B>,
    EffectBranchServices<B>
  >;
  /**
   * Runs the code once and saves its value: a saved step gives the saved value without running. The value is what
   * JSON makes of it; with a schema, what the schema gives.
   */
  readonly run: {
    <A, E, R, Output>(
      name: string,
      code: EffectStepCode<A, E, R>,
      options: RunOptions & { readonly schema: SchemaInput<Output> }
    ): Effect.Effect<Output, UndeclaredError | DeclaredOf<E>, R>;
    <A, E, R>(
      name: string,
      code: EffectStepCode<A, E, R>,
      options?: RunOptions
    ): Effect.Effect<Jsonified<A>, UndeclaredError | DeclaredOf<E>, R>;
  };
  /**
   * Waits for the first of several waits and gives its label and value. When two waits are met at once, over `serve()`
   * the one written first wins; on a worker, the one whose label sorts first. Do not rely on either.
   */
  readonly select: <const W extends Readonly<Record<string, SelectWait>>>(
    name: string,
    waits: W
  ) => Effect.Effect<SelectResult<W>, UndeclaredError>;
  /** Waits for a length of time, from 0 to 30 days. */
  readonly sleep: (
    name: string,
    duration: Duration
  ) => Effect.Effect<void, UndeclaredError>;
  /** Waits until a time. */
  readonly sleepUntil: (
    name: string,
    time: Date | string
  ) => Effect.Effect<void, UndeclaredError>;
  /** Waits for an event and gives its payload, or `Option.none()` after the timeout. */
  readonly waitForEvent: {
    <Payload>(
      name: string,
      wait: EventWait<Payload> & {
        readonly schema: SchemaInput<Payload>;
      }
    ): Effect.Effect<Option.Option<Payload>, UndeclaredError>;
    (
      name: string,
      wait: EventWait
    ): Effect.Effect<Option.Option<unknown>, UndeclaredError>;
  };
}
