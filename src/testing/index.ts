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
import type { OptionsFor } from "../definition/app";
import type {
  AnyDefinition,
  ErrorOf,
  InputOf,
  OutputJsonOf,
} from "../definition/carried";
import type { AnyJob } from "../job/types";
import type { AnyTool } from "../tools/define";
import type { SchemaInput } from "../tools/types";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { runSyncOrThrow, TestEngine } from "./engine";
import { TestEngineErrorClass } from "./errors";
import { fromRun } from "./from-run";
import type {
  TestOutcome,
  TestRun,
  TestToolOptions,
  TestToolResultOf,
  TestWorker,
  TestWorkerOptions,
  TestWorkflowOptions,
} from "./types";

export type {
  DeployCheckClient,
  NotCheckedReason,
  RunVerdict,
  StepMismatch,
} from "../check-deploy/types";
export type { TestEngineErrorCode } from "./errors";
export { TestEngineError } from "./errors";
export type { FromRunOptions, SavedRun, StoredRun } from "./from-run";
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
  TestJobRecord,
  TestJobResult,
  TestLogLine,
  TestOutcome,
  TestRun,
  TestStatus,
  TestToolOptions,
  TestToolResult,
  TestWait,
  TestWorker,
  TestWorkerOptions,
  TestWorkerRunOptions,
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

/** Starts a run of a workflow on the test engine. The doc is on {@link testWorkflow}. */
const startRun = <W extends AnyWorkflow>(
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
    dropConnection: (at = {}) => engine.dropConnection(at),
    replaceCode: (next) => runSyncOrThrow(engine.replaceCode(next)),
    journal: () => engine.journal(),
    outcome: () => engine.outcome() as TestOutcome<OutputJsonOf<W>, ErrorOf<W>>,
  };
};

/** The module of the worker, which needs packages that only a worker needs. */
const workerModule = Effect.tryPromise({
  try: () => import("./worker"),
  catch: (error) =>
    new TestEngineErrorClass({
      code: "strait.test_missing_package",
      message: `The worker could not be loaded: ${error instanceof Error ? error.message : String(error)}. Install the packages of a worker: @bufbuild/protobuf, @connectrpc/connect and @connectrpc/connect-node.`,
    }),
});

/**
 * Calls a tool once, as a worker calls it: the input is checked by the input schema, the function runs within the
 * timeout of the tool, and the output is checked by the output schema. It needs no server and no key.
 *
 * @example
 * ```ts
 * import { expect, test } from "bun:test";
 * import { defineTool } from "@strait/ts";
 * import { testTool } from "@strait/ts/testing";
 * import { z } from "zod";
 *
 * const add = defineTool(
 *   { name: "add", input: z.object({ a: z.number(), b: z.number() }), output: z.object({ sum: z.number() }) },
 *   ({ a, b }) => ({ sum: a + b })
 * );
 *
 * test("adds", async () => {
 *   expect(await testTool(add, { a: 1, b: 2 })).toEqual({ status: "completed", output: { sum: 3 } });
 * });
 * ```
 */
export const testTool = <T extends AnyTool>(
  tool: T,
  input: SchemaInput<T["input"]>,
  options: TestToolOptions = {}
): Promise<TestToolResultOf<T>> =>
  Effect.runPromise(
    Effect.flatMap(workerModule, ({ callTool }) =>
      callTool(tool, input, options)
    )
  ) as Promise<TestToolResultOf<T>>;

/**
 * Starts a worker with these jobs and tools against a gateway in memory, and resolves when it is connected. It is the
 * worker of `createWorker`: its slots, its drain and its reconnect are the real ones, in real time. It needs no server
 * and no key. Test a workflow with {@link testWorkflow}.
 *
 * @example
 * ```ts
 * import { expect, test } from "bun:test";
 * import { testWorker } from "@strait/ts/testing";
 * import { sendEmail } from "./jobs";
 *
 * test("a run in flight ends before the worker stops", async () => {
 *   const worker = await testWorker({ jobs: [sendEmail] });
 *   const run = worker.run(sendEmail, { to: "ada@example.com" });
 *   await worker.drain();
 *   expect(await run).toMatchObject({ status: "completed" });
 * });
 * ```
 */
export const testWorker = <
  const Jobs extends readonly object[] = readonly AnyJob[],
>(
  options: OptionsFor<Jobs, readonly AnyWorkflow[], TestWorkerOptions>
): Promise<TestWorker> =>
  // The mistakes of OnlyTheirKind are for the compiler: past it, only the options are left.
  Effect.runPromise(
    Effect.flatMap(workerModule, ({ startWorker }) =>
      startWorker(options as TestWorkerOptions)
    )
  );

/**
 * Starts a run of a workflow on the test engine. Nothing runs until `drive()`: then the engine sends the calls
 * Strait would send, saves the steps as Strait saves them, and stops when the run ends or waits. Move its clock with
 * `advance()`, send events with `sendEvent()`, end child runs with `resolveInvoke()`, crash a call with `crash()`, lose a
 * save with `dropConnection()`, deploy changed code with `replaceCode()`, and read `journal()` and `outcome()`.
 *
 * With `options.journal`, the run starts with saved steps, as a run that ran before: their functions do not run
 * again, and code that no longer fits them ends the run `dead_letter` with `code_changed`, as on the server.
 *
 * `testWorkflow.fromRun` takes a real run instead: it says whether the saved steps of the run still fit the workflow.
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
export const testWorkflow: typeof startRun & {
  /**
   * Says whether a real run still fits a workflow: the workflow engine runs the code over the saved steps of the run and
   * starts no step, as `checkDeploy` does for every open run. Give a client and the id of a run, open or ended, or a
   * journal that a file of the test has. The code between the steps runs.
   *
   * @example
   * ```ts
   * import { expect, test } from "bun:test";
   * import { createClient, RunId } from "@strait/ts";
   * import { testWorkflow } from "@strait/ts/testing";
   * import { checkout } from "./workflows";
   *
   * test("a run of last week still fits", async () => {
   *   const verdict = await testWorkflow.fromRun(checkout, {
   *     client: createClient(),
   *     runId: RunId("run_01HX8BQNP4"),
   *   });
   *   expect(verdict).toMatchObject({ result: "ok" });
   * });
   * ```
   */
  readonly fromRun: typeof fromRun;
} = Object.assign(startRun, { fromRun });
