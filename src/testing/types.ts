/**
 * The types of the test engine. None of them names an Effect type: `@strait/ts/testing` is a Promise API.
 *
 * @module
 */
import type { Duration } from "../duration";
import type { WorkflowRetry } from "../register/request";
import type { AnyWorkflow, Jsonified } from "../workflow/authoring/types";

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
 * - `dead_letter`: any other error ended it, the code changed, or calls failed until the limit.
 *
 * @example
 * ```ts
 * import type { TestStatus } from "@strait/ts/testing";
 *
 * const ended = (status: TestStatus) => status === "completed" || status === "failed" || status === "dead_letter";
 * ```
 */
export type TestStatus =
  "queued" | "waiting" | "completed" | "failed" | "dead_letter";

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

/**
 * The error a run ended with.
 *
 * @example
 * ```ts
 * import type { TestError } from "@strait/ts/testing";
 *
 * const error: TestError = { type: "card_declined", message: "The card was declined", step: "charge", retry: false };
 * ```
 */
export interface TestError {
  readonly data?: unknown;
  readonly message: string;
  readonly retry?: boolean;
  /** The name of the failed step whose error left the function, when one did. */
  readonly step?: string;
  readonly type?: string;
}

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
 * cleanups from the highest order down.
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
 * const outcome: TestOutcome<unknown> = await testWorkflow(checkout, { input: { orderId: "ord_1" } }).drive();
 * console.log(outcome.status, outcome.waits);
 * ```
 */
export interface TestOutcome<Output> {
  /** The calls of the run so far. */
  readonly calls: number;
  /** The cleanup run, once the run ended with `defer` steps. */
  readonly cleanup?: TestCleanup;
  /** The error of a run that ended `failed` or `dead_letter`. */
  readonly error?: TestError;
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

/**
 * How a child run of `step.invoke` ended: its output, or its error. Without a `type`, the step fails with
 * `strait.child_failed`, as Strait does for a child that failed with no declared error.
 *
 * @example
 * ```ts
 * import type { InvokeResult } from "@strait/ts/testing";
 *
 * const sent: InvokeResult = { output: { sent: true } };
 * const bounced: InvokeResult = { error: { type: "bounced", message: "The address bounced", retry: false } };
 * ```
 */
export type InvokeResult =
  | { readonly output: unknown; readonly label?: string }
  | {
      readonly error: {
        readonly data?: unknown;
        readonly message: string;
        readonly retry?: boolean;
        readonly type?: string;
      };
      readonly label?: string;
    };

/**
 * Where the next call crashes, as a process that dies: after Strait saved the step (the default), or before its
 * save left the process (the step's function ran, and its result is lost). Without a step, the call crashes after
 * its first save.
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
   * The retry policy of the workflow, as `register()` sends it: how often a failed try of a step without a policy of
   * its own is tried, and how many calls in a row may fail and save nothing. Default: 3 tries, 1 second doubling.
   */
  readonly retry?: WorkflowRetry;
}

/**
 * A run of a workflow on the test engine: Strait in memory, with a clock that moves only when the test says so.
 * Each method that changes the run sends the calls Strait would send, then returns where the run stands.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 * import { testWorkflow } from "@strait/ts/testing";
 *
 * const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
 *   await step.waitForEvent("paid", { event: `order.paid:${input.orderId}` });
 *   await step.sleep("cool-off", "1d");
 *   return { shipped: true };
 * });
 *
 * const run = testWorkflow(checkout, { input: { orderId: "ord_1" } });
 * await run.drive();
 * await run.sendEvent("order.paid:ord_1", { amount: 30 });
 * const outcome = await run.advance("1d");
 * ```
 */
export interface TestRun<Output> {
  /**
   * Moves the clock of the engine by `by` (milliseconds, or a number and ms, s, m, h or d), or to the next time the
   * run waits for when left out. Sleeps whose time came end, event waits whose timeout came give `null`, failed
   * tries and calls whose time came are tried again, and the run goes on.
   */
  readonly advance: (by?: Duration) => Promise<TestOutcome<Output>>;
  /**
   * Arms a crash of the next call, as a process that dies at that point. Strait counts the call as failed, and the
   * next call goes on from what was saved.
   */
  readonly crash: (at?: CrashPoint) => void;
  /** Sends the calls that are due, until the run ends or waits. */
  readonly drive: () => Promise<TestOutcome<Output>>;
  /** The rows of the journal, as Strait holds them now. */
  readonly journal: () => readonly JournalRow[];
  /** Where the run stands now. */
  readonly outcome: () => TestOutcome<Output>;
  /**
   * Deploys other code for the same workflow, as a fix on the same code version: the next calls run it over the
   * journal of the run, with the rules of the server for code that changed.
   */
  readonly replaceCode: (workflow: AnyWorkflow) => void;
  /**
   * Ends the oldest open invoke of the step `step` (or the invoke branch `result.label` of a select) with the
   * output or the error of its child, and the run goes on.
   */
  readonly resolveInvoke: (
    step: string,
    result: InvokeResult
  ) => Promise<TestOutcome<Output>>;
  /**
   * Sends an event to the run, as `POST /v2/events` would: the oldest open wait for its key whose filter fits takes
   * it, or it is kept for a wait that opens later. The run goes on.
   */
  readonly sendEvent: (
    event: string,
    payload?: unknown
  ) => Promise<TestOutcome<Output>>;
}

/**
 * The options of {@link testJob}.
 *
 * @example
 * ```ts
 * import type { TestJobOptions } from "@strait/ts/testing";
 *
 * const options: TestJobOptions = { attempt: 2, secrets: { STRIPE_KEY: "sk_test" } };
 * ```
 */
export interface TestJobOptions {
  /** The attempt, from 1. Default 1. */
  readonly attempt?: number;
  /** The last checkpoint of the run, as a retry sees it. */
  readonly lastCheckpoint?: unknown;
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
 * How a job ended on the test engine, and what it asked of Strait on the way.
 *
 * @example
 * ```ts
 * import type { TestJobResult } from "@strait/ts/testing";
 *
 * const output = (result: TestJobResult<number>) => (result.status === "completed" ? result.output : undefined);
 * ```
 */
export type TestJobResult<Output> =
  | {
      readonly status: "completed";
      readonly output: Output;
      readonly calls: readonly TestJobCall[];
    }
  | {
      readonly status: "failed";
      readonly error: TestError & { readonly retryable: boolean };
      readonly calls: readonly TestJobCall[];
    };
