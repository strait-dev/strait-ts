/**
 * The public types of workflows in the Promise API. No type here names an Effect type: the Promise API is plain
 * TypeScript.
 *
 * @module
 */

/**
 * A length of time: milliseconds as a number, or a number with a unit: `ms`, `s`, `m`, `h` or `d`.
 *
 * @example
 * ```ts
 * import type { Duration } from "@strait/ts";
 *
 * const coolOff: Duration = "10m";
 * const short: Duration = 1500;
 * ```
 */
export type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`;

/**
 * What the function of a step learns about it.
 *
 * @example
 * ```ts
 * import type { StepInfo } from "@strait/ts";
 *
 * const headers = (info: StepInfo): Record<string, string> => ({ "Idempotency-Key": info.idempotencyKey });
 * ```
 */
export interface StepInfo {
  /** The number of this try, from 1. */
  readonly attempt: number;
  /** The idempotency key to give the APIs the step calls: the key of the run, `_`, and the step key. */
  readonly idempotencyKey: string;
  /** The step key: 32 hex characters, the same in every try and every call of the run. */
  readonly key: string;
  /** Aborted when the step must stop: the call ended, or another branch decided the group of this one. */
  readonly signal: AbortSignal;
}

/**
 * A schema of the Standard Schema spec: Zod, Valibot, ArkType, or an Effect Schema through
 * `Schema.toStandardSchemaV1`.
 *
 * @example
 * ```ts
 * import type { StandardSchema } from "@strait/ts";
 *
 * const positive: StandardSchema<unknown, number> = {
 *   "~standard": {
 *     version: 1,
 *     vendor: "example",
 *     validate: (value) =>
 *       typeof value === "number" && value > 0 ? { value } : { issues: [{ message: "a positive number" }] },
 *   },
 * };
 * ```
 */
export interface StandardSchema<Input = unknown, Output = Input> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown
    ) => StandardResult<Output> | Promise<StandardResult<Output>>;
    readonly types?:
      | { readonly input: Input; readonly output: Output }
      | undefined;
  };
}

/**
 * The result of the `validate` function of a {@link StandardSchema}.
 *
 * @example
 * ```ts
 * import type { StandardResult } from "@strait/ts";
 *
 * const ok: StandardResult<number> = { value: 1 };
 * ```
 */
export type StandardResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<{ readonly message: string }> };

/**
 * The value of a type after a trip through JSON: what a step returns on the first run and on every replay. A `Date`
 * becomes a string, a field that is `undefined` or a function goes away, and an `undefined` item of a list becomes
 * `null`.
 *
 * @example
 * ```ts
 * import type { Jsonified } from "@strait/ts";
 *
 * type Saved = Jsonified<{ at: Date; note?: string }>; // { at: string; note?: string }
 * ```
 */
export type Jsonified<T> = T extends { toJSON: (...args: never[]) => infer J }
  ? Jsonified<J>
  : T extends string | number | boolean | null
    ? T
    : T extends Dropped
      ? undefined
      : T extends ReadonlyArray<infer U>
        ? Array<U extends Dropped ? null : Jsonified<U>>
        : T extends object
          ? JsonObject<T>
          : unknown;

/** The values that JSON leaves out of an object, and writes as `null` in a list. */
type Dropped = undefined | symbol | ((...args: never[]) => unknown);

/** The keys of an object that JSON keeps: `Optional` picks the ones that may be `undefined`, so may go away. */
type KeptKeys<T, Optional extends boolean> = {
  [K in keyof T]-?: K extends string
    ? [Exclude<T[K], undefined>] extends [never]
      ? never
      : [Exclude<T[K], undefined>] extends [Dropped]
        ? never
        : (undefined extends T[K] ? true : false) extends Optional
          ? K
          : never
    : never;
}[keyof T];

/** An object after a trip through JSON: a field that may be `undefined` may go away. */
type JsonObject<T> = Flat<
  { [K in KeptKeys<T, false>]: Jsonified<T[K]> } & {
    [K in KeptKeys<T, true>]?: Jsonified<Exclude<T[K], undefined>>;
  }
>;

/** One object type in place of an intersection, so an editor shows its fields. */
type Flat<T> = { [K in keyof T]: T[K] };

/**
 * The retry policy of a step, sent to Strait with each failed try. Absent fields take the policy of the workflow.
 *
 * @example
 * ```ts
 * import type { StepRetryPolicy } from "@strait/ts";
 *
 * const policy: StepRetryPolicy = { max_attempts: 5, backoff: "exponential", initial_delay_secs: 2 };
 * ```
 */
export interface StepRetryPolicy {
  readonly backoff?: "exponential" | "fixed" | "linear" | "custom";
  readonly delays_secs?: readonly number[];
  readonly give_up_after_secs?: number;
  readonly initial_delay_secs?: number;
  readonly jitter_pct?: number;
  readonly max_attempts?: number;
  readonly max_delay_secs?: number;
  readonly retry_on?: ReadonlyArray<
    "job_error" | "unreachable" | "crash" | "system_error"
  >;
}

/**
 * The options of `step.run`.
 *
 * @example
 * ```ts
 * import type { RunOptions } from "@strait/ts";
 *
 * const options: RunOptions = { retry: { max_attempts: 3 } };
 * ```
 */
export interface RunOptions {
  /** The retry policy of the step. */
  readonly retry?: StepRetryPolicy;
}

/**
 * The function of one branch of a group. It gets a `step` of its own: the steps of the branch are called on it.
 *
 * @example
 * ```ts
 * import type { BranchFunction } from "@strait/ts";
 *
 * const eu: BranchFunction = (step) => step.run("call", () => 7);
 * ```
 */
export type BranchFunction = (step: Step) => unknown;

/**
 * The branches of a group: a list, whose labels are the indexes `"0"`, `"1"`, ..., or an object, whose labels are
 * its keys.
 *
 * @example
 * ```ts
 * import type { Branches } from "@strait/ts";
 *
 * const regions: Branches = { eu: (step) => step.run("call", () => 1), us: (step) => step.run("call", () => 2) };
 * ```
 */
export type Branches =
  readonly BranchFunction[] | Readonly<Record<string, BranchFunction>>;

type LabelOf<B extends Branches> = B extends readonly BranchFunction[]
  ? `${number}`
  : keyof B & string;
type BranchValue<F> = F extends (step: Step) => infer R
  ? Jsonified<Awaited<R>>
  : never;
type ValueOf<B extends Branches> =
  B extends ReadonlyArray<infer F>
    ? BranchValue<F>
    : { [K in keyof B]: BranchValue<B[K]> }[keyof B];

/**
 * What `step.race` returns: the label of the branch that ended first, and its value.
 *
 * @example
 * ```ts
 * import type { RaceResult } from "@strait/ts";
 *
 * type Fastest = RaceResult<{ eu: () => number; us: () => number }>; // { label: "eu" | "us"; value: number }
 * ```
 */
export interface RaceResult<B extends Branches> {
  readonly label: LabelOf<B>;
  readonly value: ValueOf<B>;
}

/**
 * The steps of a workflow. Each method takes the name of the step first; the name and how many times the branch used
 * it before make the step key, so a loop may use one name. Steps of one branch run one after the other: `await` each
 * one, or use a group for work at the same time.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 *
 * export const welcome = defineWorkflow({ name: "welcome" }, async (input: { email: string }, step) => {
 *   const user = await step.run("load-user", () => ({ email: input.email }));
 *   await step.sleep("wait-a-day", "1d");
 *   return step.run("send-tips", () => `tips sent to ${user.email}`);
 * });
 * ```
 */
export interface Step {
  /**
   * Runs the branches at the same time. The first branch that ends decides, with its value or its error; that end is
   * saved before the code sees it, and the other branches are stopped.
   */
  readonly race: <const B extends Branches>(
    name: string,
    branches: B
  ) => Promise<RaceResult<B>>;
  /**
   * Runs `fn` once: when its result is saved, later calls of the run return the saved result and do not run `fn`
   * again. A failed try is tried again as Strait decides. With `schema`, the result is checked against it on the
   * first run and on every replay, and the step returns what the schema gives.
   */
  readonly run: {
    <T>(
      name: string,
      fn: (info: StepInfo) => T | PromiseLike<T>,
      options?: RunOptions
    ): Promise<Jsonified<Awaited<T>>>;
    <T, Output>(
      name: string,
      fn: (info: StepInfo) => T | PromiseLike<T>,
      options: RunOptions & {
        readonly schema: StandardSchema<unknown, Output>;
      }
    ): Promise<Output>;
  };
  /** Waits for a length of time, from 0 to 30 days. The run sleeps in Strait: nothing runs meanwhile. */
  readonly sleep: (name: string, duration: Duration) => Promise<void>;
}

/**
 * The options of a workflow.
 *
 * @example
 * ```ts
 * import type { WorkflowOptions } from "@strait/ts";
 *
 * const options: WorkflowOptions = { name: "charge" };
 * ```
 */
export interface WorkflowOptions {
  /** The name of the workflow: its slug in Strait. 1 to 255 characters, no control characters. */
  readonly name: string;
}

/**
 * A workflow: its name and its function. `serve()` and `createWorker()` run it; `@strait/ts/testing` drives it.
 *
 * @example
 * ```ts
 * import { defineWorkflow, type WorkflowDefinition } from "@strait/ts";
 *
 * export const hello: WorkflowDefinition<{ name: string }, string> = defineWorkflow(
 *   { name: "hello" },
 *   async (input: { name: string }, step) => step.run("greet", () => `hello ${input.name}`)
 * );
 * ```
 */
export interface WorkflowDefinition<Input, Output> {
  /** The function of the workflow. */
  readonly handler: (input: Input, step: Step) => Output | PromiseLike<Output>;
  /** The name of the workflow. */
  readonly name: string;
}
