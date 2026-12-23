/**
 * The types of the test engine. None of them names an Effect type: `@strait/ts/testing` is a Promise API.
 *
 * @module
 */

import type {
  AnySchema,
  ErrorOf,
  InputOf,
  OutputJsonOf,
  Sent,
} from "../definition/carried";
import type { Duration } from "../duration";
import type { AnyJob } from "../job/types";
import type { LoggerOption } from "../log/logger";
import type { RetryPolicy } from "../retry";
import type { AnyTool } from "../tools/define";
import type { SchemaInput } from "../tools/types";
import type { ReconnectConfig } from "../worker/reconnect";
import type {
  AnyWorkflow,
  InvokeTarget,
  Jsonified,
} from "../workflow/authoring/types";
import type { WorkflowError } from "../workflow/authoring/workflow-error";

/**
 * A value that Strait keeps in object storage instead of in a row: its key, its size in bytes and its SHA-256.
 *
 * @example
 * ```ts
 * import type { ValueRef } from "@strait/ts/testing";
 *
 * const ref: ValueRef = { key: "values/v1", size: 40_000, sha256: "a".repeat(64) };
 * ```
 */
export interface ValueRef {
  readonly key: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * The error of a row of the journal, as Strait keeps it.
 *
 * @example
 * ```ts
 * import type { JournalError } from "@strait/ts/testing";
 *
 * const declined: JournalError = { type: "card_declined", message: "The card was declined", retry: false };
 * ```
 */
export interface JournalError {
  readonly cut?: boolean;
  readonly data?: unknown;
  readonly message: string;
  readonly reason?: string;
  readonly retry?: boolean;
  readonly retry_after_ms?: number;
  readonly type?: string;
}

/**
 * One row of the step journal of a run, with the fields of the workflow protocol: one row for each step the code
 * reached. `options.journal` of {@link testWorkflow} takes the same rows, to start a run with saved steps.
 *
 * @example
 * ```ts
 * import type { JournalRow } from "@strait/ts/testing";
 *
 * const charged: JournalRow = { name: "charge", type: "run", state: "completed", result: { id: "ch_1" } };
 * ```
 */
export interface JournalRow {
  readonly attempt?: number;
  /** The branch path: empty outside of groups. */
  readonly branch?: string;
  /** The run an invoke started, and how it ended. */
  readonly child?: {
    readonly run_id: string;
    readonly state?:
      | "completed"
      | "failed"
      | "timed_out"
      | "expired"
      | "canceled"
      | "dead_letter";
  };
  /** 0 for the first step with this name in its branch, then 1, and so on. Absent means 0. */
  readonly counter?: number;
  /** The label of the branch that decided a race, an all or a select. */
  readonly decided_by?: string;
  readonly error?: JournalError;
  readonly name: string;
  /** The order of a `defer`. */
  readonly order?: number;
  /** The result. Absent means there is none, which is not the same as `null`. */
  readonly result?: unknown;
  /** A result over the inline limit, kept by reference. */
  readonly result_ref?: ValueRef;
  /** The delay before the next try of a failed try. */
  readonly retry_in_ms?: number;
  readonly state: "running" | "waiting" | "completed" | "failed";
  /** An event wait that ended by its timeout: the code got `null`. */
  readonly timed_out?: true;
  /** The step type: `run`, `sleep`, `sleep_until`, `wait_for_event`, `invoke`, `select`, `race`, `all`, ... */
  readonly type: string;
}

/**
 * Where a run stands, as Strait would have it:
 *
 * - `queued`: a call is due at the time in `waits` (a failed try or a failed call is tried again then).
 * - `waiting`: every branch waits for something in `waits`: time, an event or a child run.
 * - `completed`: the function returned `output`.
 * - `failed`: the function threw a declared error with `retry: false`.
 * - `timed_out`: the run took longer than its `runTimeout`, whatever it did at that moment.
 * - `dead_letter`: any other error ended it, the code changed, or calls failed until the limit.
 *
 * @example
 * ```ts
 * import type { TestStatus } from "@strait/ts/testing";
 *
 * const ended = (status: TestStatus) => status !== "queued" && status !== "waiting";
 * ```
 */
export type TestStatus =
  "queued" | "waiting" | "completed" | "failed" | "timed_out" | "dead_letter";

/**
 * Why a run ended `failed` or `dead_letter`, as Strait records it: `non_retryable` (a declared error with
 * `retry: false`), `job_error` (any other error, or calls that failed until the limit), `crash` (calls that crashed
 * until the limit) or `code_changed` (the code no longer fits the journal).
 *
 * @example
 * ```ts
 * import type { TestEndReason } from "@strait/ts/testing";
 *
 * const reason: TestEndReason = "code_changed";
 * ```
 */
export type TestEndReason =
  "non_retryable" | "job_error" | "crash" | "code_changed";

/** What every error of a run has. */
interface TestErrorFields {
  readonly message: string;
  readonly retry?: boolean;
  /** The name of the failed step whose error left the function, when one did. */
  readonly step?: string;
}

/** A declared error as plain data: its type, and its data when its class has a schema of data. */
type DeclaredFields<Failure extends WorkflowError> =
  Failure extends WorkflowError
    ? { readonly type: NonNullable<Failure["type"]> } & ([
        Failure["data"],
      ] extends [undefined]
        ? { readonly data?: undefined }
        : { readonly data: Failure["data"] })
    : never;

/** An error that the definition does not declare. */
interface UndeclaredTestError extends TestErrorFields {
  readonly data?: undefined;
  readonly type?: string;
  /** The data of the error, as JSON. No definition says what it is: declare the error to get it as `data`. */
  readonly undeclaredData?: unknown;
}

/**
 * The error a run ended with. `Failure` is the errors the job or the workflow declares: `data` has the type of their
 * data, as their schema gives it, and is `undefined` for every other error.
 *
 * @example
 * ```ts
 * import { defineError } from "@strait/ts";
 * import type { TestError } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const CardDeclined = defineError("card_declined", { data: z.object({ last4: z.string() }), retry: false });
 * const last4 = (error: TestError<InstanceType<typeof CardDeclined>>) => error.data?.last4;
 * ```
 */
export type TestError<Failure extends WorkflowError = never> =
  (TestErrorFields & DeclaredFields<Failure>) | UndeclaredTestError;

/** Where a wait is: the name of its step, its branch path when it is in a group, and its label in a select. */
interface WaitPlace {
  readonly branch?: string;
  /** The label of the wait in its select. */
  readonly label?: string;
  readonly step: string;
}

/**
 * What a run waits for: time, an event, a child run, the next try of a failed step, or the next call after a
 * failed call. Times are ISO strings in the time of the engine.
 *
 * @example
 * ```ts
 * import type { TestWait } from "@strait/ts/testing";
 *
 * const describe = (wait: TestWait) => (wait.kind === "event" ? `event ${wait.event}` : wait.kind);
 * ```
 */
export type TestWait =
  | (WaitPlace & { readonly kind: "sleep"; readonly until: string })
  | (WaitPlace & {
      readonly kind: "event";
      readonly event: string;
      readonly filter?: Readonly<Record<string, unknown>>;
      readonly timeoutAt?: string;
    })
  | (WaitPlace & {
      readonly kind: "invoke";
      readonly target: { readonly kind: string; readonly slug: string };
      readonly input?: unknown;
      readonly timeoutAt?: string;
    })
  | {
      readonly kind: "retry";
      readonly step: string;
      readonly branch?: string;
      readonly attempt: number;
      readonly at: string;
    }
  | { readonly kind: "call"; readonly at: string };

/**
 * The cleanup run that Strait starts when a run with `defer` steps ends (in any way but `code_changed`): it runs the
 * cleanups from the highest order down. A cleanup that fails is tried again by the retry policy of the workflow; the
 * test does not wait between its tries.
 *
 * @example
 * ```ts
 * import type { TestCleanup } from "@strait/ts/testing";
 *
 * const ok = (cleanup: TestCleanup | undefined) => cleanup?.status !== "failed";
 * ```
 */
export interface TestCleanup {
  readonly error?: TestError;
  /** The rows of the cleanup run: one `cleanup` step for each cleanup that ran. */
  readonly journal: readonly JournalRow[];
  readonly status: "completed" | "failed";
}

/**
 * Where a run under test stands, and why: what {@link TestRun} methods return. Compare it in a test: a failing
 * check prints the whole decision, such as the waits of a run that did not end.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 * import { testWorkflow, type TestOutcome } from "@strait/ts/testing";
 *
 * const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
 *   await step.waitForEvent("paid", { event: `order.paid:${input.orderId}` });
 *   await step.sleep("cool-off", "1d");
 *   return { shipped: true };
 * });
 *
 * const outcome: TestOutcome<{ shipped: boolean }> = await testWorkflow(checkout, { input: { orderId: "ord_1" } }).drive();
 * console.log(outcome.status, outcome.waits);
 * ```
 */
export interface TestOutcome<Output, Failure extends WorkflowError = never> {
  /** The calls of the run so far. */
  readonly calls: number;
  /** The cleanup run, once the run ended with `defer` steps. */
  readonly cleanup?: TestCleanup;
  /** The error of a run that ended `failed`, `timed_out` or `dead_letter`. */
  readonly error?: TestError<Failure>;
  /** The time of the engine, as an ISO string. */
  readonly now: string;
  /** The output of a `completed` run, as JSON made it. */
  readonly output?: Jsonified<Output>;
  /** Why the run ended `failed` or `dead_letter`. */
  readonly reason?: TestEndReason;
  readonly status: TestStatus;
  /** What a `queued` or `waiting` run waits for. Empty once it ended. */
  readonly waits: readonly TestWait[];
}

/** An error of a child run that the child does not declare. */
interface UndeclaredChildError {
  readonly data?: undefined;
  readonly message: string;
  readonly retry?: boolean | undefined;
  /** A code of Strait. Left out, `strait.child_failed`. */
  readonly type?: `strait.${string}` | undefined;
}

/**
 * How a child run of `step.invoke` ended, by the definition of the child: the JSON of its output, or its error. The
 * error is one the child declares, as an instance of its class or as the `error` of a run of `testWorkflow`. Any other
 * failure has only a `message`, and the step fails with `strait.child_failed`, as in Strait.
 *
 * @example
 * ```ts
 * import { defineError, defineJob } from "@strait/ts";
 * import type { InvokeResult } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const Bounced = defineError("bounced", { retry: false });
 * const sendEmail = defineJob(
 *   { slug: "send-email", input: z.object({ to: z.string() }), errors: [Bounced] },
 *   async () => ({ sent: true })
 * );
 *
 * const sent: InvokeResult<typeof sendEmail> = { output: { sent: true } };
 * const bounced: InvokeResult<typeof sendEmail> = { error: new Bounced("no such address") };
 * ```
 */
export type InvokeResult<D extends InvokeTarget> =
  | {
      readonly output: OutputJsonOf<D>;
      /** The label of the wait, when the step is a select. */
      readonly label?: string;
    }
  | {
      readonly error:
        | (DeclaredFields<ErrorOf<D>> & {
            readonly message: string;
            readonly retry?: boolean | undefined;
          })
        | UndeclaredChildError;
      /** The label of the wait, when the step is a select. */
      readonly label?: string;
    };

/**
 * A value of JSON.
 *
 * @example
 * ```ts
 * import type { JsonValue } from "@strait/ts/testing";
 *
 * const payload: JsonValue = { amount: 30, tags: ["paid"] };
 * ```
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

/**
 * An event a test sends: one of `defineEvent`, called with the parts of its key, or the key and the schema of a wait
 * that was written with a plain key.
 *
 * @example
 * ```ts
 * import type { TestEvent } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const Paid = z.object({ amount: z.number() });
 * const paid: TestEvent<typeof Paid> = { event: "order.ord_1.paid", schema: Paid };
 * ```
 */
export interface TestEvent<Payload extends AnySchema | undefined = undefined> {
  /** The full key of the event. */
  readonly event: string;
  /** The schema of the payload. */
  readonly schema?: Payload;
}

/** What a test sends with an event: what its schema takes, or any JSON when it has none. */
type EventPayload<Payload> = [Payload] extends [undefined]
  ? JsonValue
  : Sent<Payload>;

/**
 * The save at which the next call crashes, or loses its connection. A crash is a process that dies: after Strait saved the step (the default), or before its
 * save left the process (the step's function ran, and its result is lost). Without a step, it is the first save
 * of the call.
 *
 * @example
 * ```ts
 * import type { CrashPoint } from "@strait/ts/testing";
 *
 * const lost: CrashPoint = { step: "charge", when: "before_save" };
 * ```
 */
export interface CrashPoint {
  readonly step?: string;
  readonly when?: "after_save" | "before_save";
}

/**
 * The options of {@link testWorkflow}.
 *
 * @example
 * ```ts
 * import type { TestWorkflowOptions } from "@strait/ts/testing";
 *
 * const options: TestWorkflowOptions<{ orderId: string }> = {
 *   input: { orderId: "ord_1" },
 *   journal: [{ name: "charge", type: "run", state: "completed", result: { id: "ch_1" } }],
 *   now: "2026-01-01T00:00:00.000Z",
 * };
 * ```
 */
export interface TestWorkflowOptions<Input> {
  /** The code version the run was started on. Default `test`. */
  readonly codeVersion?: string;
  /** The input of the run. */
  readonly input?: Input;
  /** The rows saved before the first call: a run that ran before, as Strait would send it. */
  readonly journal?: readonly JournalRow[];
  /** The time of the engine when the run starts. Default: the time of the machine. */
  readonly now?: Date | string | number;
  /**
   * A retry policy in place of the `retry` of the workflow: how often a failed try of a step without a policy of its
   * own is tried, and how many calls in a row may fail and save nothing. Default: the one of `defineWorkflow`, else 3
   * tries, 1 second doubling.
   */
  readonly retry?: RetryPolicy;
  /**
   * A run timeout in place of the `runTimeout` of the workflow: how long the whole run may take, waits included. When the
   * clock of the engine passes it the run ends `timed_out`, and its cleanups run. A step that is still running then, in
   * real time, is stopped. Default: the one of `defineWorkflow`, else no limit.
   */
  readonly runTimeout?: Duration;
}

/**
 * A run of a workflow on the test engine: Strait in memory, with a clock that moves only when the test says so.
 * Each method that changes the run sends the calls Strait would send, then returns where the run stands.
 *
 * @example
 * ```ts
 * import { defineEvent, defineWorkflow } from "@strait/ts";
 * import { testWorkflow } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const paid = defineEvent("order.{orderId}.paid", z.object({ amount: z.number() }));
 * const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
 *   await step.waitForEvent("paid", paid({ orderId: input.orderId }));
 *   await step.sleep("cool-off", "1d");
 *   return { shipped: true };
 * });
 *
 * const run = testWorkflow(checkout, { input: { orderId: "ord_1" } });
 * await run.drive();
 * await run.sendEvent(paid({ orderId: "ord_1" }), { amount: 30 });
 * const outcome = await run.advance("1d");
 * ```
 */
export interface TestRun<Output, Failure extends WorkflowError = never> {
  /**
   * Moves the clock of the engine by `by` (milliseconds, or a number and ms, s, m, h or d), or to the next time the
   * run waits for when left out. Sleeps whose time came end, event waits whose timeout came give `null`, failed
   * tries and calls whose time came are tried again, and the run goes on.
   */
  readonly advance: (by?: Duration) => Promise<TestOutcome<Output, Failure>>;
  /**
   * Arms a crash of the next call, as a process that dies at that point. Strait counts the call as failed, and the
   * next call goes on from what was saved.
   */
  readonly crash: (at?: CrashPoint) => void;
  /** Sends the calls that are due, until the run ends or waits. */
  readonly drive: () => Promise<TestOutcome<Output, Failure>>;
  /**
   * Arms a network fault of the next call: a save gets no answer, and the SDK sends it again, as in production, after
   * about 0.1 seconds of real time. By default Strait saved the step and its answer was lost; with
   * `when: "before_save"` the save never reached Strait. The function of the step runs once either way.
   */
  readonly dropConnection: (at?: CrashPoint) => void;
  /** The rows of the journal, as Strait holds them now. */
  readonly journal: () => readonly JournalRow[];
  /** Where the run stands now. */
  readonly outcome: () => TestOutcome<Output, Failure>;
  /**
   * Deploys other code for the same workflow, as a fix on the same code version: the next calls run it over the
   * journal of the run, with the rules of the server for code that changed.
   */
  readonly replaceCode: (workflow: AnyWorkflow) => void;
  /**
   * Ends the oldest open invoke of the step `step` (or the invoke branch `result.label` of a select) with the
   * output or the error of its child, and the run goes on. `child` is the job or the workflow the step invokes: it gives
   * the types of the output and of the errors, and the output is checked with its schema.
   */
  readonly resolveInvoke: <D extends InvokeTarget>(
    step: string,
    child: D,
    result: InvokeResult<D>
  ) => Promise<TestOutcome<Output, Failure>>;
  /**
   * Sends an event to the run, as `POST /v2/events` would: the oldest open wait for its key whose filter fits takes
   * it, or it is kept for a wait that opens later. The run goes on.
   *
   * It takes an event of `defineEvent`, as `strait.sendEvent` does, and checks the payload with its schema first. For a
   * wait with a plain key give `{ event: "the.key", schema }`. Without a schema the payload is any JSON.
   */
  readonly sendEvent: <Payload extends AnySchema | undefined = undefined>(
    event: TestEvent<Payload>,
    payload: EventPayload<Payload>
  ) => Promise<TestOutcome<Output, Failure>>;
}

/** What every call under test may be given: a job, a tool, on a test worker or without one. */
interface TestCallOptions {
  /** The attempt, from 1. Default 1. */
  readonly attempt?: number;
  /** What `ctx.idempotencyKey` says. Default: `ik_test`, as in `testWorkflow`. */
  readonly idempotencyKey?: string;
  /**
   * Cancels the run when it aborts, as `run.cancel()` does: `ctx.signal` aborts, the result is `canceled` at once, and
   * what the code still returns goes nowhere.
   */
  readonly signal?: AbortSignal;
  /**
   * How long the call may take, in real time, as the timeout of the job in Strait. `ctx.deadline` is when it ends. Then
   * `ctx.signal` aborts, and the call fails and may be tried again. Default: no limit.
   */
  readonly timeout?: Duration;
}

/**
 * The options of a call on a test worker, and of {@link testTool}.
 *
 * @example
 * ```ts
 * import type { TestToolOptions } from "@strait/ts/testing";
 *
 * const options: TestToolOptions = { attempt: 2, timeout: "5s" };
 * ```
 */
export interface TestToolOptions extends TestCallOptions {}

/**
 * The options of {@link testJob}.
 *
 * @example
 * ```ts
 * import type { TestJobOptions } from "@strait/ts/testing";
 *
 * const options: TestJobOptions = { attempt: 2, secrets: { STRIPE_KEY: "sk_test" }, memory: { cursor: "page_3" } };
 * ```
 */
export interface TestJobOptions extends TestCallOptions {
  /** The run data that earlier attempts of the run kept, by key. */
  readonly data?: Readonly<Record<string, unknown>>;
  /** What `ctx.deadline` says. Default: none. The attempt is not stopped at it: `timeout` stops it. */
  readonly deadline?: Date;
  /** The last checkpoint of the run, as a retry sees it. */
  readonly lastCheckpoint?: unknown;
  /** The job memory that earlier runs of the job kept, by key. */
  readonly memory?: Readonly<Record<string, unknown>>;
  /** The secrets of the job, by name. */
  readonly secrets?: Readonly<Record<string, string>>;
}

/**
 * One thing a job asked of Strait through its run context: a log line, progress, a checkpoint, run data, job
 * memory, a spawn, and so on.
 *
 * @example
 * ```ts
 * import type { TestJobCall } from "@strait/ts/testing";
 *
 * const isProgress = (call: TestJobCall) => call.name === "progress";
 * ```
 */
export interface TestJobCall {
  readonly input: unknown;
  readonly name: string;
}

/**
 * One line of `ctx.log`.
 *
 * @example
 * ```ts
 * import type { TestLogLine } from "@strait/ts/testing";
 *
 * const isWarning = (line: TestLogLine) => line.level === "warn";
 * ```
 */
export interface TestLogLine {
  readonly data?: unknown;
  readonly level: "debug" | "info" | "warn" | "error";
  readonly message: string;
}

/**
 * What a job asked of Strait while it ran: every call in order, and the same read for a test.
 *
 * @example
 * ```ts
 * import type { TestJobRecord } from "@strait/ts/testing";
 *
 * const slugs = (record: TestJobRecord) => record.spawned.map((child) => child.slug);
 * ```
 */
export interface TestJobRecord {
  readonly calls: readonly TestJobCall[];
  /** The run data at the end, by key. */
  readonly data: Readonly<Record<string, unknown>>;
  /** The lines of `ctx.log`, in order. Strait gets them in batches, one a second. */
  readonly logs: readonly TestLogLine[];
  /** The job memory at the end, by key. */
  readonly memory: Readonly<Record<string, unknown>>;
  /** The child runs that `ctx.spawn` started, in order. None of them runs. */
  readonly spawned: readonly {
    readonly input: unknown;
    readonly slug: string;
  }[];
  /** The text of `ctx.chunk`, joined. */
  readonly streamed: string;
}

/** The error of a call that failed, and whether Strait would try the run again. @internal */
export type TestCallError<Failure extends WorkflowError> =
  TestError<Failure> & {
    readonly retryable: boolean;
  };

/**
 * How a job ended on the test engine, and what it asked of Strait on the way.
 *
 * @example
 * ```ts
 * import type { TestJobResult } from "@strait/ts/testing";
 *
 * const output = (result: TestJobResult<number>) => (result.status === "completed" ? result.output : undefined);
 * ```
 */
export type TestJobResult<
  Output,
  Failure extends WorkflowError = never,
> = TestJobRecord &
  (
    | { readonly status: "completed"; readonly output: Output }
    | { readonly status: "failed"; readonly error: TestCallError<Failure> }
    | { readonly status: "canceled"; readonly error: TestCallError<never> }
  );

/**
 * How a call of a tool ended: the JSON of its output, its error, or a cancel.
 *
 * @example
 * ```ts
 * import type { TestToolResult } from "@strait/ts/testing";
 *
 * const output = (result: TestToolResult<number>) => (result.status === "completed" ? result.output : undefined);
 * ```
 */
export type TestToolResult<Output> =
  | { readonly status: "completed"; readonly output: Output }
  | { readonly status: "failed"; readonly error: TestCallError<never> }
  | { readonly status: "canceled"; readonly error: TestCallError<never> };

/** The input of a job as its caller sends it, or the mistake of a workflow in its place. @internal */
export type TestInput<J extends AnyJob | AnyWorkflow> = J extends AnyWorkflow
  ? "this is a workflow: test it with testWorkflow"
  : InputOf<J>;

/** The result of a call of the tool `T`. @internal */
export type TestToolResultOf<T extends AnyTool> = TestToolResult<
  Jsonified<SchemaInput<T["output"]>>
>;

/**
 * The options of {@link testWorker}: those of `createWorker` that a test can see.
 *
 * @example
 * ```ts
 * import type { TestWorkerOptions } from "@strait/ts/testing";
 * import { sendEmail } from "./jobs";
 *
 * const options: TestWorkerOptions = { jobs: [sendEmail], slots: 1, drainTimeout: "1s" };
 * ```
 */
export interface TestWorkerOptions {
  /** How long `drain()` waits for calls before it stops them. Default: `"30s"`. */
  readonly drainTimeout?: Duration | undefined;
  readonly jobs?: readonly AnyJob[] | undefined;
  /** Where the worker logs. Default: `false`, no log. */
  readonly logger?: LoggerOption | undefined;
  /** The reconnect curve, in real time. Default: that of `createWorker`, from 250 ms. */
  readonly reconnect?: ReconnectConfig | undefined;
  /** How many calls the worker runs at once. More of them wait. Default: 8. */
  readonly slots?: number | undefined;
  readonly tools?: readonly AnyTool[] | undefined;
}

/**
 * The options of a run on a {@link TestWorker}.
 *
 * @example
 * ```ts
 * import type { TestWorkerRunOptions } from "@strait/ts/testing";
 *
 * const options: TestWorkerRunOptions = { timeout: "2s", memory: { cursor: "page_3" } };
 * ```
 */
export interface TestWorkerRunOptions extends TestCallOptions {
  /** The run data that earlier attempts of the run kept, by key. */
  readonly data?: Readonly<Record<string, unknown>>;
  /** The job memory that earlier runs of the job kept, by key. */
  readonly memory?: Readonly<Record<string, unknown>>;
}

/**
 * A worker on a gateway in memory, made by {@link testWorker}.
 *
 * @example
 * ```ts
 * import type { TestWorker } from "@strait/ts/testing";
 *
 * const restart = async (worker: TestWorker) => {
 *   await worker.dropConnection();
 *   await worker.drain();
 * };
 * ```
 */
export interface TestWorker {
  /** Calls a tool of the worker, and gives how the call ended. */
  readonly call: <T extends AnyTool>(
    tool: T,
    input: SchemaInput<T["input"]>,
    options?: TestToolOptions
  ) => Promise<TestToolResultOf<T>>;
  /** Drains the worker as SIGTERM does: it takes no new call, the running ones end, and it stops. */
  readonly drain: () => Promise<void>;
  /**
   * Breaks the connection, and resolves when the worker is connected again. The calls that run go on, and Strait gets
   * the results that they had no connection for.
   */
  readonly dropConnection: () => Promise<void>;
  /** Runs one attempt of a job of the worker, and gives how it ended and what it asked of Strait. */
  readonly run: <J extends AnyJob | AnyWorkflow>(
    job: J,
    input: TestInput<J>,
    options?: TestWorkerRunOptions
  ) => Promise<TestJobResult<OutputJsonOf<J>, ErrorOf<J>>>;
  /** Stops the worker at once. The calls that run are aborted. */
  readonly stop: () => Promise<void>;
}
