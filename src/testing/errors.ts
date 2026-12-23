/**
 * The error of the test engine. Its type names no Effect type, so `@strait/ts/testing` stays a Promise API.
 *
 * @module
 */
import { Data } from "effect";

/**
 * The stable codes of {@link TestEngineError}:
 *
 * - `strait.test_no_wait`: `resolveInvoke` found no open invoke of that step, or the step invokes another child.
 * - `strait.test_not_json`: an input, a payload or an output that is not JSON.
 * - `strait.test_invalid_output`: `resolveInvoke` got an output that the output schema of the child refuses.
 * - `strait.test_invalid_error`: `resolveInvoke` got an error that the child does not declare, or whose data does not
 *   fit its schema.
 * - `strait.test_invalid_payload`: `sendEvent` got a payload that the schema of the event refuses.
 * - `strait.test_invalid_journal`: a row of `options.journal` breaks the rules of the protocol.
 * - `strait.test_invalid_option`: an option of `testWorkflow`, or an argument of a method, that cannot be read.
 * - `strait.test_not_a_workflow`: a value that `defineWorkflow` did not make, or a workflow of another name.
 * - `strait.test_runaway`: the run took 1,000 calls without waiting or ending.
 * - `strait.test_invalid_tool`: `testTool` got a tool that no worker takes: the message says why.
 * - `strait.test_not_on_worker`: a job or a tool that the test worker was not given.
 * - `strait.test_worker_stopped`: the test worker stopped before the call ended, or before it began.
 * - `strait.test_missing_package`: `testWorker` and `testTool` need the packages of a worker, and one is not installed.
 *
 * @example
 * ```ts
 * import type { TestEngineErrorCode } from "@strait/ts/testing";
 *
 * const code: TestEngineErrorCode = "strait.test_no_wait";
 * ```
 */
export type TestEngineErrorCode =
  | "strait.test_no_wait"
  | "strait.test_not_json"
  | "strait.test_invalid_output"
  | "strait.test_invalid_error"
  | "strait.test_invalid_payload"
  | "strait.test_invalid_journal"
  | "strait.test_invalid_option"
  | "strait.test_not_a_workflow"
  | "strait.test_runaway"
  | "strait.test_invalid_tool"
  | "strait.test_not_on_worker"
  | "strait.test_worker_stopped"
  | "strait.test_missing_package";

/** The class behind {@link TestEngineError}, for the code of the engine. @internal */
export class TestEngineErrorClass extends Data.TaggedError("TestEngineError")<{
  readonly code: TestEngineErrorCode;
  readonly message: string;
}> {}

/**
 * The test engine was used in a way it cannot follow. `code` is stable, and `message` says what was wrong, where
 * the run stands, and the fix.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 * import { testWorkflow, TestEngineError } from "@strait/ts/testing";
 * import { sendEmail } from "./jobs";
 *
 * const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
 *   await step.waitForEvent("paid", { event: `order.paid:${input.orderId}` });
 *   await step.sleep("cool-off", "1d");
 *   return { shipped: true };
 * });
 *
 * const run = testWorkflow(checkout, { input: { orderId: "ord_1" } });
 * await run.drive();
 * await run.resolveInvoke("send-receipt", sendEmail, { error: { message: "it bounced" } }).catch((error: unknown) => {
 *   if (error instanceof TestEngineError && error.code === "strait.test_no_wait") console.log(error.message);
 * });
 * ```
 */
export interface TestEngineError extends Error {
  readonly _tag: "TestEngineError";
  readonly code: TestEngineErrorCode;
}

/** A class of errors, by its shape: `new` makes one and `instanceof` tells one. */
interface ErrorClass<Fields, E> {
  readonly prototype: E;
  new (fields: Fields): E;
}

/**
 * The class of {@link TestEngineError}, for `instanceof`.
 *
 * @example
 * ```ts
 * import { TestEngineError } from "@strait/ts/testing";
 *
 * const misused = (error: unknown) => error instanceof TestEngineError;
 * ```
 */
export const TestEngineError: ErrorClass<
  { readonly code: TestEngineErrorCode; readonly message: string },
  TestEngineError
> = TestEngineErrorClass;
