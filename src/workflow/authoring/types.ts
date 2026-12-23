/**
 * The public types of workflows in the Promise API. No type here names an Effect type: the Promise API is plain
 * TypeScript.
 *
 * @module
 */
import type { RunId } from "../../client/ids";
import type {
  AnySchema,
  Carried,
  Handled,
  InputOf,
  OutputOf,
  Sent,
} from "../../definition/carried";
import type { EventRef } from "../../definition/event";
import type { Duration } from "../../duration";
import type { SchemaInput } from "../../job/schema";
import type { AnyJob } from "../../job/types";
import type { AnyDeclaredError } from "./declared";

export type { Duration } from "../../duration";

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
 * What the code of a workflow learns about its run: the third argument of its function. It has only values that are the
 * same in every call of the run, its cleanup call included, so code that reads them takes the same steps each time.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 *
 * export const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step, ctx) => {
 *   await step.run("link", () => `order ${input.orderId} is run ${ctx.runId}`);
 * });
 * ```
 */
export interface WorkflowContext {
  /**
   * The idempotency key of the run: the one its trigger was given, or one that Strait made. For a call inside a step use
   * the key of the step, `info.idempotencyKey`.
   */
  readonly idempotencyKey: string;
  /** The run. */
  readonly runId: RunId;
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

type BranchValue<F> = F extends (step: Step) => infer R
  ? Jsonified<Awaited<R>>
  : never;

/**
 * What `step.race` returns: the label of the branch that ended first, and its value. The label says which value came.
 *
 * @example
 * ```ts
 * import type { RaceResult } from "@strait/ts";
 *
 * type Fastest = RaceResult<{ eu: () => number; us: () => string }>;
 * // { label: "eu"; value: number } | { label: "us"; value: string }
 * ```
 */
export type RaceResult<B extends Branches> =
  B extends ReadonlyArray<infer F>
    ? { readonly label: `${number}`; readonly value: BranchValue<F> }
    : {
        [K in keyof B & string]: {
          readonly label: K;
          readonly value: BranchValue<B[K]>;
        };
      }[keyof B & string];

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
 * The options of a wait for an event of `defineEvent`.
 *
 * @example
 * ```ts
 * import type { EventWaitOptions } from "@strait/ts";
 *
 * const options: EventWaitOptions = { timeout: "3d", filter: { eq: [["by", "ana"]] } };
 * ```
 */
export type EventWaitOptions = Pick<EventWait, "filter" | "timeout">;

/**
 * What `step.invoke` starts: a job of `defineJob` or a workflow of `defineWorkflow`, of either API flavor.
 *
 * @example
 * ```ts
 * import { defineJob, type InvokeTarget } from "@strait/ts";
 * import { z } from "zod";
 *
 * const target: InvokeTarget = defineJob({ slug: "send-email", input: z.object({}) }, async () => ({ sent: true }));
 * ```
 */
export type InvokeTarget = AnyJob | AnyWorkflow;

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

/** The wait of `step.select` for a child run. */
interface InvokeWait<T extends InvokeTarget> extends InvokeOptions {
  /** What the child sends, checked against the input of `invoke`. */
  readonly input: InputOf<T>;
  readonly invoke: T;
}

/**
 * One wait of `step.select`: a sleep, a time, an event, or a child run. `step.select` checks the input of a child
 * against its definition.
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
  | InvokeWait<InvokeTarget>;

/** One wait of a select as the code writes it: the input of a child is checked by {@link CheckedWaits}. */
type WrittenWait =
  | Exclude<SelectWait, InvokeWait<InvokeTarget>>
  | (Omit<InvokeWait<InvokeTarget>, "input"> & { readonly input: unknown });

/**
 * The waits of a select by label.
 *
 * @internal
 */
export type WrittenWaits = Readonly<Record<string, WrittenWait>>;

/** The waits of a select, where the input of each child is what its caller sends. */
type CheckedWaits<W> = {
  readonly [K in keyof W]: W[K] extends {
    readonly invoke: infer T extends InvokeTarget;
  }
    ? InvokeWait<T>
    : W[K];
};

/**
 * What `step.select` takes. The waits are never `never`: that branch is where the compiler reads `W` from, as the code
 * wrote it, and the other one is what it checks.
 *
 * @internal
 */
export type SelectWaits<W> = [W] extends [never] ? W : CheckedWaits<W>;

type WaitValue<W> = W extends {
  readonly invoke: infer T extends InvokeTarget;
}
  ? OutputOf<T>
  : W extends { readonly event: string }
    ? W extends { readonly schema: infer S extends AnySchema }
      ? Handled<S> | null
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
 * export const welcome = defineWorkflow({ slug: "welcome" }, async (input: { email: string }, step) => {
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
   * Starts a child run of a workflow or a job with the input its caller sends, and waits for its end: it returns the
   * output of the child as its output schema gives it, or throws its error. A declared error of the child arrives as its
   * class, with `childRunId`. An output that does not fit the output schema of the child throws
   * `strait.invalid_result`.
   */
  readonly invoke: <const T extends InvokeTarget>(
    name: string,
    target: T,
    input: InputOf<T>,
    options?: InvokeOptions
  ) => Promise<OutputOf<T>>;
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
  readonly select: <const W extends WrittenWaits>(
    name: string,
    waits: SelectWaits<W>
  ) => Promise<SelectResult<W>>;
  /** Waits for a length of time, from 0 to 30 days. The run sleeps in Strait: nothing runs meanwhile. */
  readonly sleep: (name: string, duration: Duration) => Promise<void>;
  /** Waits until a time, which may have passed. A string is a time of RFC 3339. */
  readonly sleepUntil: (name: string, time: Date | string) => Promise<void>;
  /**
   * Waits for an event and returns its payload, or `null` after the timeout. Give it an event of `defineEvent`, or a
   * key and a schema. An event sent before the wait opened counts: the run does not sleep.
   *
   * A payload that is `null` goes through the schema too. When the schema takes `null`, the step gives `null` for it as
   * it does for the timeout; the Effect API tells the two apart.
   */
  readonly waitForEvent: {
    <Payload extends AnySchema>(
      name: string,
      wait: EventRef<Payload> & EventWaitOptions,
      options?: EventWaitOptions
    ): Promise<Handled<Payload> | null>;
    (
      name: string,
      wait: EventWait & { readonly schema?: undefined }
    ): Promise<unknown>;
  };
}

/**
 * The options of a workflow: its slug, the schemas of its input and output, and the errors it declares. A schema is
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
 * const options: WorkflowOptions = { slug: "charge", input: Order, errors: [CardDeclined] };
 * ```
 */
export interface WorkflowOptions<
  Slug extends string = string,
  In extends AnySchema | undefined = AnySchema | undefined,
  Out extends AnySchema | undefined = AnySchema | undefined,
  Errors extends readonly AnyDeclaredError[] = readonly AnyDeclaredError[],
> {
  /**
   * The errors the workflow declares. A step or a child run that failed with one of these types throws it as its
   * class, with its data checked by its schema, and a parent that invokes this workflow gets them the same way. In the
   * Effect API the code fails with these and no others.
   */
  readonly errors?: Errors;
  /**
   * The schema of the input. It is checked at the start of each call, before any step, and the code gets what it
   * gives. An input that does not fit ends the run with `strait.invalid_input`, which names the field, and is never
   * tried again. Its JSON Schema is the `input_schema` of the workflow in registration and the describe answer.
   */
  readonly input?: In;
  /** A name for people, as a job has. Default: the slug. */
  readonly name?: string | undefined;
  /**
   * The schema of the output. The value the code returns is checked before the run completes, and again by each reader,
   * so the schema must take the JSON of what it gives. A value that does not fit ends the run with
   * `strait.invalid_output`, never tried again.
   */
  readonly output?: Out;
  /** The slug of the workflow in Strait, unique in the project: 1 to 255 characters, no control characters. */
  readonly slug: Slug;
}

/**
 * What a caller sends to a workflow whose input has the schema `In`: its encoded side, or the type the code gives its
 * input when it has none.
 *
 * @internal
 */
export type WorkflowInput<In, Code> = [In] extends [undefined]
  ? Code
  : Sent<In>;

/**
 * A workflow of either API flavor: its slug, its schemas and its declared errors. `serve()` and `createWorker()` run
 * it; `step.invoke` starts it as a child; `@strait/ts/testing` drives it.
 *
 * `Input` is what a caller sends, the encoded side of the input schema: a `Schema.NumberFromString` field is a string.
 * `Output` is what a reader who has the workflow gets, the decoded side of the output schema.
 *
 * @example
 * ```ts
 * import { defineWorkflow, type WorkflowDefinition } from "@strait/ts";
 *
 * export const hello: WorkflowDefinition<"hello", { name: string }, string> = defineWorkflow(
 *   { slug: "hello" },
 *   async (input: { name: string }, step) => step.run("greet", () => `hello ${input.name}`)
 * );
 * ```
 */
export interface WorkflowDefinition<
  Slug extends string,
  Input,
  Output,
  Errors extends readonly AnyDeclaredError[] = readonly [],
  Json = Jsonified<Output>,
> {
  /** The types of the workflow, for the compiler only. It is never set. */
  readonly "~types"?:
    | Carried<Slug, Input, Output, Json, Errors, "always">
    | undefined;
  /** The errors the workflow declares. */
  readonly errors: Errors;
  /** The schema of the input, when the workflow has one. */
  readonly input?: AnySchema | undefined;
  readonly kind: "workflow";
  /** The name for people, when the workflow has one. */
  readonly name?: string | undefined;
  /** The schema of the output, when the workflow has one. */
  readonly output?: AnySchema | undefined;
  /** The slug of the workflow in Strait. */
  readonly slug: Slug;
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
 *   defineWorkflow({ slug: "hello" }, async (input: { name: string }, step) => step.run("greet", () => input.name)),
 * ];
 * ```
 */
export type AnyWorkflow = WorkflowDefinition<
  string,
  never,
  unknown,
  readonly AnyDeclaredError[],
  unknown
>;
