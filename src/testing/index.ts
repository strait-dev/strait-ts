/**
 * `@strait/ts/testing`: the test engine. A workflow runs against Strait in memory, on the same core and with the
 * same replay rules as in production, with a clock that moves only when the test says so. A job runs on an
 * in-memory run API. Nothing reaches a network, and no key or server is needed: `strait test` runs it with
 * `STRAIT_TEST=1`.
 *
 * @module
 */
import { Effect } from "effect";
import { Digest } from "effect/crypto";
import type {
  AnyDefinition,
  ErrorOf,
  InputOf,
  OutputJsonOf,
} from "../definition/carried";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { runSyncOrThrow, TestEngine } from "./engine";
import type { TestEngineErrorClass } from "./errors";
import type { TestOutcome, TestRun, TestWorkflowOptions } from "./types";

export type { TestEngineErrorCode } from "./errors";
export { TestEngineError } from "./errors";
export { testJob } from "./job";
export type {
  CrashPoint,
  InvokeResult,
  JournalError,
  JournalRow,
  JsonValue,
  TestCleanup,
  TestEndReason,
  TestError,
  TestEvent,
  TestJobCall,
  TestJobOptions,
  TestJobResult,
  TestOutcome,
  TestRun,
  TestStatus,
  TestWait,
  TestWorkflowOptions,
  ValueRef,
} from "./types";

/** The options argument: required when the workflow takes an input, so a test cannot forget it. */
type OptionsArgs<W extends AnyDefinition> =
  undefined extends InputOf<W>
    ? [options?: TestWorkflowOptions<InputOf<W>>]
    : [
        options: TestWorkflowOptions<InputOf<W>> & {
          readonly input: InputOf<W>;
        },
      ];

/**
 * Starts a run of a workflow on the test engine. Nothing runs until `drive()`: then the engine sends the calls
 * Strait would send, saves the steps as Strait saves them, and stops when the run ends or waits. Move its clock with
 * `advance()`, send events with `sendEvent()`, end child runs with `resolveInvoke()`, crash a call with `crash()`,
 * deploy changed code with `replaceCode()`, and read `journal()` and `outcome()`.
 *
 * With `options.journal`, the run starts with saved steps, as a run that ran before: their functions do not run
 * again, and code that no longer fits them ends the run `dead_letter` with `code_changed`, as on the server.
 *
 * @example
 * ```ts
 * import { expect, test } from "bun:test";
 * import { defineEvent, defineWorkflow } from "@strait/ts";
 * import { testWorkflow } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const paid = defineEvent("order.{orderId}.paid", z.object({ amount: z.number() }));
 * const checkout = defineWorkflow({ slug: "checkout" }, async (input: { orderId: string }, step) => {
 *   await step.run("charge", () => ({ charged: input.orderId }));
 *   const payment = await step.waitForEvent("paid", paid({ orderId: input.orderId }));
 *   await step.sleep("cool-off", "10m");
 *   return step.run("ship", () => ({ shipped: payment !== null }));
 * });
 *
 * test("a paid order ships after the cool-off", async () => {
 *   const run = testWorkflow(checkout, { input: { orderId: "ord_1" } });
 *   expect(await run.drive()).toMatchObject({ status: "waiting" });
 *   await run.sendEvent(paid({ orderId: "ord_1" }), { amount: 30 });
 *   expect(await run.advance("10m")).toMatchObject({ status: "completed", output: { shipped: true } });
 *   expect(run.journal().map((row) => row.name)).toEqual(["charge", "paid", "cool-off", "ship"]);
 * });
 * ```
 */
export const testWorkflow = <W extends AnyWorkflow>(
  workflow: W,
  ...[options]: OptionsArgs<W>
): TestRun<OutputJsonOf<W>, ErrorOf<W>> => {
  const engine = runSyncOrThrow(
    TestEngine.make(workflow, (options ?? {}) as TestWorkflowOptions<unknown>)
  );
  let queue: Promise<unknown> = Promise.resolve();
  /** Runs one step of the test after the one before it, and gives where the run stands then. */
  const step = (
    effect: Effect.Effect<void, TestEngineErrorClass, Digest.Digest>
  ): Promise<TestOutcome<OutputJsonOf<W>, ErrorOf<W>>> => {
    const next = queue.then(() =>
      Effect.runPromise(
        effect.pipe(
          // Each method of the handle is an entry point: it provides WebCrypto once.
          // @effect-diagnostics-next-line strictEffectProvide:off
          Effect.provide(Digest.layerWebCrypto),
          Effect.map(
            () => engine.outcome() as TestOutcome<OutputJsonOf<W>, ErrorOf<W>>
          )
        )
      )
    );
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    drive: () => step(engine.drive),
    advance: (by) => step(engine.advance(by)),
    sendEvent: (event, payload) => step(engine.sendEvent(event, payload)),
    resolveInvoke: (name, child, result) =>
      step(engine.resolveInvoke(name, child, result)),
    crash: (at = {}) => engine.crash(at),
    replaceCode: (next) => runSyncOrThrow(engine.replaceCode(next)),
    journal: () => engine.journal(),
    outcome: () => engine.outcome() as TestOutcome<OutputJsonOf<W>, ErrorOf<W>>,
  };
};
