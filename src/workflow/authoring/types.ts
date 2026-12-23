/**
 * The public types of workflows in the Promise API. No type here names an Effect type: the Promise API is plain
 * TypeScript.
 *
 * @module
 */
import type {
  EffectSchemaLike,
  SchemaAdapter,
  SchemaInput,
  SchemaType,
} from "../../job/schema";
import type { StandardSchemaV1 } from "../../standard-schema";
import type { AnyDeclaredError } from "./declared";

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
 * `Schema.toStandardSchemaV1`. A schema slot of the workflow API (`input`, `output`, the `data` of `defineError`, the
 * `schema` of a step) takes it, and also takes an Effect Schema as it is.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { StandardSchema } from "@strait/ts";
 *
 * const positive: StandardSchema<unknown, number> = Schema.toStandardSchemaV1(Schema.Number);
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
 * What `step.all` returns: the value of each branch, as a list for a list of branches and as an object for an object.
 *
 * @example
 * ```ts
 * import type { AllResult } from "@strait/ts";
 *
 * type Checks = AllResult<{ fraud: () => number; tax: () => Promise<number> }>; // { fraud: number; tax: number }
 * ```
 */
export type AllResult<B extends Branches> = {
  -readonly [K in keyof B]: BranchValue<B[K]>;
};

/**
 * The options of `step.all`.
 *
 * @example
 * ```ts
 * import type { AllOptions } from "@strait/ts";
 *
 * const options: AllOptions = { failFast: true, concurrency: 5 };
 * ```
 */
export interface AllOptions {
  /**
   * At most this many branches hold a place at once, from the first in item order; a branch that waits keeps its
   * place. A whole number of at least 1. Left out, every branch starts at once.
   */
  readonly concurrency?: number;
  /**
   * The first branch that fails decides the all: its error is saved as the row of the all and is the error of
   * `step.all`, and the other branches are stopped. Left out, `step.all` waits for every branch and then throws the
   * error of the first branch, in item order, that failed.
   */
  readonly failFast?: boolean;
}

/**
 * A filter on the payload of an event: every condition must hold. A path is dot separated into nested objects. A
 * number compares by value, everything else by its text, and `null` stands for a field that is null or absent.
 *
 * @example
 * ```ts
 * import type { EventFilter } from "@strait/ts";
 *
 * const paid: EventFilter = { eq: [["status", "paid"]], has: ["receipt.id"] };
 * ```
 */
export interface EventFilter {
  readonly eq?: ReadonlyArray<
    readonly [path: string, value: string | number | boolean | null]
  >;
  readonly has?: readonly string[];
  readonly ne?: ReadonlyArray<
    readonly [path: string, value: string | number | boolean | null]
  >;
}

/**
 * A wait for an event: its key, a filter on its payload, and how long to wait at most. With `schema`, the payload is
 * checked against it and the step returns what the schema gives.
 *
 * @example
 * ```ts
 * import type { EventWait } from "@strait/ts";
 *
 * const shipped: EventWait = { event: "order.shipped:ord_123", timeout: "7d" };
 * ```
 */
export interface EventWait<Payload = unknown> {
  /** The event key, 1 to 512 characters: the event must be sent with this key. */
  readonly event: string;
  /** The conditions the payload must meet. */
  readonly filter?: EventFilter;
  /** The schema of the payload: an Effect Schema or any Standard Schema. */
  readonly schema?: SchemaInput<Payload>;
  /** How long to wait at most, 1 ms to 30 days. Then the step gives `null`. Left out, the run waits as long as it lives. */
  readonly timeout?: Duration;
}

/**
 * A job as `step.invoke` takes it: anything with a slug and a run function, such as the jobs `serve()` takes. The
 * types of its input and output come from its run function.
 *
 * @example
 * ```ts
 * import type { JobTarget } from "@strait/ts";
 *
 * const sendEmail: JobTarget<{ to: string }, { sent: boolean }> = { slug: "send-email", run: async () => ({ sent: true }) };
 * ```
 */
export interface JobTarget<Input, Output> {
  readonly run: (
    input: Input,
    ...rest: never[]
  ) => Output | PromiseLike<Output>;
  readonly slug: string;
}

/**
 * What `step.invoke` starts: a workflow of `defineWorkflow`, or a job.
 *
 * @example
 * ```ts
 * import type { InvokeTarget } from "@strait/ts";
 *
 * const target: InvokeTarget = { slug: "send-email", run: async () => ({ sent: true }) };
 * ```
 */
export type InvokeTarget =
  | WorkflowDefinition<never, unknown, readonly AnyDeclaredError[]>
  | JobTarget<never, unknown>;

/**
 * The input type of an invoke target.
 *
 * @example
 * ```ts
 * import type { InputOf, JobTarget } from "@strait/ts";
 *
 * type In = InputOf<JobTarget<{ to: string }, boolean>>; // { to: string }
 * ```
 */
export type InputOf<T> = T extends {
  readonly run: (input: infer I, ...rest: never[]) => unknown;
}
  ? I
  : T extends {
        readonly "~types"?:
          | { readonly input: (input: infer I) => void }
          | undefined;
      }
    ? I
    : never;

/**
 * The output type of an invoke target, as the run of the child ends with it.
 *
 * @example
 * ```ts
 * import type { JobTarget, OutputOf } from "@strait/ts";
 *
 * type Out = OutputOf<JobTarget<{ to: string }, { sent: boolean }>>; // { sent: boolean }
 * ```
 */
export type OutputOf<T> = T extends {
  readonly run: (input: never, ...rest: never[]) => infer R;
}
  ? Awaited<R>
  : T extends {
        readonly "~types"?: { readonly output: infer O } | undefined;
      }
    ? O
    : never;

/**
 * The options of `step.invoke`.
 *
 * @example
 * ```ts
 * import type { InvokeOptions } from "@strait/ts";
 *
 * const options: InvokeOptions = { timeout: "1h", version: "v12" };
 * ```
 */
export interface InvokeOptions {
  /** How long to wait for the child at most, 1 ms to 30 days. Then the step fails. */
  readonly timeout?: Duration;
  /** The code version of the child to run. Left out, the current one. */
  readonly version?: string;
}

/**
 * One wait of `step.select`: a sleep, a time, an event, or a child run.
 *
 * @example
 * ```ts
 * import type { SelectWait } from "@strait/ts";
 *
 * const waits: Record<string, SelectWait> = { approved: { event: "approved:ord_1" }, timeout: { sleep: "1d" } };
 * ```
 */
export type SelectWait =
  | { readonly sleep: Duration }
  | { readonly until: Date | string }
  | EventWait<unknown>
  | ({
      readonly invoke: InvokeTarget;
      readonly input: unknown;
    } & InvokeOptions);

type WaitValue<W> = W extends { readonly invoke: infer T }
  ? Jsonified<OutputOf<T>>
  : W extends { readonly event: string }
    ? W extends { readonly schema: SchemaInput<unknown> }
      ? SchemaType<W["schema"]> | null
      : unknown
    : undefined;

/**
 * What `step.select` returns: the label of the wait that resolved first, and its result.
 *
 * @example
 * ```ts
 * import type { SelectResult } from "@strait/ts";
 *
 * type Picked = SelectResult<{ approved: { event: string }; timeout: { sleep: "1d" } }>;
 * ```
 */
export type SelectResult<W> = {
  [K in keyof W & string]: {
    readonly label: K;
    readonly value: WaitValue<W[K]>;
  };
}[keyof W & string];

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
   * Runs the branches at the same time, each with a `step` of its own, and returns the value of each. See
   * {@link AllOptions} for what happens when a branch fails. To go on when a branch fails, catch its error in the
   * branch.
   */
  readonly all: <const B extends Branches>(
    name: string,
    branches: B,
    options?: AllOptions
  ) => Promise<AllResult<B>>;
  /**
   * Registers a cleanup of the run. When the run has ended, whatever its end, Strait runs the cleanups in a cleanup
   * call, the last registered first; each is a step with its own key and tries. The cleanup gets no `step`.
   */
  readonly defer: (
    name: string,
    cleanup: (info: StepInfo) => unknown
  ) => Promise<void>;
  /**
   * Starts a child run of a workflow or a job with the input, and waits for its end: it returns the output of the
   * child, or throws its error. A declared error of a child workflow arrives as its class, with `childRunId`. An
   * output that does not fit the output schema of the target throws `strait.invalid_result`.
   */
  readonly invoke: <const T extends InvokeTarget>(
    name: string,
    target: T,
    input: InputOf<T>,
    options?: InvokeOptions
  ) => Promise<Jsonified<OutputOf<T>>>;
  /**
   * Whether this run takes the new way of a change to the code named `id`. A run that began before the change keeps
   * the old way; the answer never changes for a run. Remove the old way once no run that began before is left.
   */
  readonly patched: (id: string) => Promise<boolean>;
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
        readonly schema: SchemaInput<Output>;
      }
    ): Promise<Output>;
  };
  /**
   * Waits for the first of several waits, which Strait decides, and returns its label and result. A wait for an
   * event that timed out gives `null`; a sleep gives `undefined`. When two waits are met at once, over `serve()` the
   * one written first wins; on a worker, the one whose label sorts first. Do not rely on either.
   */
  readonly select: <const W extends Readonly<Record<string, SelectWait>>>(
    name: string,
    waits: W
  ) => Promise<SelectResult<W>>;
  /** Waits for a length of time, from 0 to 30 days. The run sleeps in Strait: nothing runs meanwhile. */
  readonly sleep: (name: string, duration: Duration) => Promise<void>;
  /** Waits until a time, which may have passed. A string is a time of RFC 3339. */
  readonly sleepUntil: (name: string, time: Date | string) => Promise<void>;
  /**
   * Waits for an event with the key and returns its payload, or `null` after the timeout. An event sent before the
   * wait opened counts: the run does not sleep.
   */
  readonly waitForEvent: {
    <Payload>(
      name: string,
      wait: EventWait<Payload> & {
        readonly schema: SchemaInput<Payload>;
      }
    ): Promise<Payload | null>;
    (name: string, wait: EventWait): Promise<unknown>;
  };
}

/**
 * The options of a workflow: its name, the schemas of its input and output, and the errors it declares. A schema is
 * an Effect Schema or any Standard Schema (Zod, Valibot, ArkType, ...), as the schemas of `defineJob` are; the types of
 * the input and the output of the code come from them.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineError, type WorkflowOptions } from "@strait/ts";
 *
 * const CardDeclined = defineError("card_declined", { retry: false });
 * const Order = Schema.Struct({ orderId: Schema.String, total: Schema.Number });
 * const options: WorkflowOptions = { name: "charge", input: Order, errors: [CardDeclined] };
 * ```
 */
export interface WorkflowOptions<
  Errors extends readonly AnyDeclaredError[] = readonly AnyDeclaredError[],
  Input = unknown,
  Output = unknown,
> {
  /**
   * The errors the workflow declares. A step or a child run that failed with one of these types throws it as its
   * class, with its data checked by its schema, and a parent that invokes this workflow gets them the same way.
   */
  readonly errors?: Errors;
  /**
   * The schema of the input. It is checked at the start of each call, before any step, and the code gets what it
   * gives. An input that does not fit ends the run with `strait.invalid_input`, which names the field, and is never
   * tried again. Its JSON Schema is the `input_schema` of the workflow in registration and the describe answer.
   */
  readonly input?: SchemaInput<Input>;
  /**
   * The name of the workflow, which is its slug in Strait: what `defineJob` calls `slug`. 1 to 255 characters, no
   * control characters.
   */
  readonly name: string;
  /**
   * The schema of the output. The value the code returns is checked before the run completes; an Effect Schema
   * encodes it, as the output of a job is. A value that does not fit ends the run with `strait.invalid_output`, never
   * tried again.
   */
  readonly output?: SchemaInput<Output>;
}

/**
 * The JSON a schema takes: the encoded side of an Effect Schema, the input type of a Standard Schema, the type of a
 * `SchemaAdapter`. What a caller sends for the input of a workflow, and gets for its output.
 *
 * @internal
 */
export type SchemaEncoded<S> =
  S extends EffectSchemaLike<unknown>
    ? S["Encoded"]
    : S extends StandardSchemaV1<infer I, unknown>
      ? I
      : S extends SchemaAdapter<infer A>
        ? A
        : never;

/**
 * What a caller sends for the input, or gets for the output, of a workflow whose slot has the schema `S`: its encoded
 * side, or `Code`, the type of the code, when the slot has no schema.
 *
 * @internal
 */
export type CallerType<S, Code> = [S] extends [undefined]
  ? Code
  : SchemaEncoded<S>;

/**
 * A workflow of either API flavor: its name, its schemas and its declared errors. `serve()` and `createWorker()` run
 * it; `step.invoke` starts it as a child; `@strait/ts/testing` drives it. `Input` and `Output` are what a caller sends
 * and gets: the encoded side of a schema that has one, so a `Schema.NumberFromString` field is a string here and a
 * number in the code.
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
export interface WorkflowDefinition<
  Input,
  Output,
  Errors extends readonly AnyDeclaredError[] = readonly [],
> {
  /** The types of the input and the output, for the compiler only. It is never set. */
  readonly "~types"?:
    | {
        readonly input: (input: Input) => void;
        readonly output: Output;
      }
    | undefined;
  /** The errors the workflow declares. */
  readonly errors: Errors;
  /** The schema of the input, when the workflow has one. */
  readonly input?: SchemaInput<unknown> | undefined;
  /** The name of the workflow: its slug in Strait. */
  readonly name: string;
  /** The schema of the output, when the workflow has one. */
  readonly output?: SchemaInput<unknown> | undefined;
}

/**
 * Any workflow of either API flavor, whatever its input, output and errors: what `serve({ workflows })` and
 * `createWorker({ workflows })` take.
 *
 * @example
 * ```ts
 * import { defineWorkflow, type AnyWorkflow } from "@strait/ts";
 *
 * export const workflows: readonly AnyWorkflow[] = [
 *   defineWorkflow({ name: "hello" }, async (input: { name: string }, step) => step.run("greet", () => input.name)),
 * ];
 * ```
 */
export type AnyWorkflow = WorkflowDefinition<
  never,
  unknown,
  readonly AnyDeclaredError[]
>;
