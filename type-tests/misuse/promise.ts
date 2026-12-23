/**
 * T2 for the Promise API: wrong code that must not compile, each with a correct twin. How to read and add a case:
 * `type-tests/README.md`.
 */
import { type App, CardDeclined, chargeCard, checkout, orderApproved, reserveStock, sendReceipt } from "@shop/jobs";
import { checkDeploy, createClient, defineApp, defineEvent, defineJob, defineTool, defineWorkflow, register, type RunContext, RunId, type Step, type StraitClient } from "@strait/ts";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { runCheckDeploy } from "@strait/ts/node";
import { testJob, testTool, testWorker, testWorkflow } from "@strait/ts/testing";
import { serve } from "@strait/ts/serve";
import { createWorker } from "@strait/ts/worker";
import { Schema } from "effect";
import { z } from "zod";

declare const step: Step;
declare const ctx: RunContext;
declare const client: StraitClient;
/** The client of a service that has only the type of the app. */
declare const strait: StraitClient<App>;
/** A function that needs no app takes a client that has one. */
export const plain: StraitClient = strait;

const Receipt = z.object({ receiptId: z.string() });
const State = z.object({ state: z.enum(["open", "shut"]) });
const Order = z.object({ orderId: z.string() });
/** Text in, a number out: its JSON is no value of it, so a reader cannot check the output again. */
const OneWay = z.object({ size: z.string().transform(Number) });
const TwoWay = z.object({ size: z.codec(z.string(), z.number(), { decode: Number, encode: String }) });
/** A job whose caller sends text and whose code gets a number. */
export const remind = defineJob(
  { slug: "remind", input: Schema.Struct({ minutes: Schema.NumberFromString }) },
  async (input) => input.minutes
);
const lookUp = defineTool({ name: "look_up", input: Order, output: Receipt }, (input) => ({ receiptId: input.orderId }));

/** A job that collects its triggers. */
export const collected = defineJob({ slug: "collected", input: Order, batch: { window: "10s" } }, async (inputs) => inputs.length);
const app = defineApp({ jobs: [remind] });

export const cases = async () => {
  //! [promise.job.wrong-output] TS2322
  defineJob({ slug: "a", input: Order, output: Receipt }, async () => /*!*/({ receiptId: 1 }));
  //= twin
  defineJob({ slug: "a", input: Order, output: Receipt }, async () => ({ receiptId: "1" }));

  //! [promise.job.missing-output-field] TS2322
  defineJob({ slug: "a", input: Order, output: Receipt }, async () => /*!*/({}));
  //= twin
  defineJob({ slug: "a", input: Order, output: Receipt }, async () => ({ receiptId: "1" }));

  //! [promise.job.misspelled-input-field] TS2551
  defineJob({ slug: "a", input: Order }, async (input) => input./*!*/orderID);
  //= twin
  defineJob({ slug: "a", input: Order }, async (input) => input.orderId);

  //! [promise.workflow.wrong-output] TS2322
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, async () => /*!*/({ receiptId: 1 }));
  //= twin
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, async () => ({ receiptId: "1" }));

  //! [promise.workflow.missing-output-field] TS2322
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, async () => /*!*/({}));
  //= twin
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, async () => ({ receiptId: "1" }));

  //! [promise.workflow.misspelled-input-field] TS2551
  defineWorkflow({ slug: "a", input: Order }, async (input) => input./*!*/orderID);
  //= twin
  defineWorkflow({ slug: "a", input: Order }, async (input) => input.orderId);

  //! [promise.step.run.saved-date] TS2339
  (await step.run("a", () => ({ at: new Date() }))).at./*!*/getTime();
  //= twin
  (await step.run("a", () => ({ at: new Date() }))).at.slice(0, 10);

  //! [promise.step.invoke.job.wrong-input] TS2322
  await step.invoke("a", sendReceipt, { /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  await step.invoke("a", sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.step.invoke.job.unknown-field] TS2353
  await step.invoke("a", sendReceipt, { orderId: "1", email: "a@example.com", /*!*/copy: true });
  //= twin
  await step.invoke("a", sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.step.invoke.job.decoded-input] TS2322
  await step.invoke("a", remind, { /*!*/minutes: 5 });
  //= twin
  await step.invoke("a", remind, { minutes: "5" });

  //! [promise.step.invoke.workflow.wrong-input] TS2741
  await step.invoke("a", reserveStock, { orderId: "1", items: [/*!*/{ sku: "tea" }] });
  //= twin
  await step.invoke("a", reserveStock, { orderId: "1", items: [{ sku: "tea", quantity: 1 }] });

  //! [promise.step.select.invoke.wrong-input] TS2322
  await step.select("a", { sent: { invoke: sendReceipt, input: { /*!*/orderId: 1, email: "a@example.com" } } });
  //= twin
  await step.select("a", { sent: { invoke: sendReceipt, input: { orderId: "1", email: "a@example.com" } } });

  //! [promise.step.select.misspelled-label] TS2367
  if (/*!*/(await step.select("a", { late: { sleep: "1d" }, sent: { event: "sent" } })).label === "lates") return;
  //= twin
  if ((await step.select("a", { late: { sleep: "1d" }, sent: { event: "sent" } })).label === "late") return;

  //! [promise.step.wait-for-event.unchecked-timeout] TS2531
  /*!*/(await step.waitForEvent("a", { event: "a", schema: Receipt, timeout: "1d" })).receiptId;
  //= twin
  (await step.waitForEvent("a", { event: "a", schema: Receipt, timeout: "1d" }))?.receiptId;

  //! [promise.step.wait-for-event.misspelled-event] TS2561
  await step.waitForEvent("a", orderApproved({ /*!*/orderID: "o_1" }));
  //= twin
  await step.waitForEvent("a", orderApproved({ orderId: "o_1" }));

  //! [promise.step.wait-for-event.missing-key-part] TS2554
  await step.waitForEvent("a", /*!*/orderApproved());
  //= twin
  await step.waitForEvent("a", orderApproved({ orderId: "o_1" }));

  //! [promise.step.wait-for-event.misspelled-payload-field] TS2339
  (await step.waitForEvent("a", orderApproved({ orderId: "o_1" })))?./*!*/bye;
  //= twin
  (await step.waitForEvent("a", orderApproved({ orderId: "o_1" })))?.by;

  //! [promise.step.select.misspelled-payload-field] TS2339
  (await step.select("a", { yes: orderApproved({ orderId: "o_1" }) })).value?./*!*/bye;
  //= twin
  (await step.select("a", { yes: orderApproved({ orderId: "o_1" }) })).value?.by;

  //! [promise.ctx.no-waits] TS2339
  ctx./*!*/waitForEvent;
  //= twin
  step.waitForEvent;

  //! [promise.event.no-schema] TS2554
  /*!*/defineEvent("day-closed");
  //= twin
  defineEvent("day-closed", Order);

  //! [promise.step.sleep.wrong-duration] TS2345
  await step.sleep("a", /*!*/"3 days");
  //= twin
  await step.sleep("a", "3d");

  //! [promise.ctx.spawn.unknown-slug] TS2345
  await ctx.spawn(/*!*/"send-recept", { orderId: "1", email: "a@example.com" });
  //= twin
  await ctx.spawn(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.ctx.spawn.wrong-input] TS2322
  await ctx.spawn(sendReceipt, { /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  await ctx.spawn(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.ctx.spawn.wait] TS2554
  await ctx.spawn(sendReceipt, { orderId: "1", email: "a@example.com" }, /*!*/{ waitForRun: true });
  //= twin
  await step.invoke("a", sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.ctx.continue-as-new.wrong-input] TS2322
  defineJob({ slug: "a", input: Order }, async (_input, run) => run.continueAsNew({ /*!*/orderId: 1 }));
  //= twin
  defineJob({ slug: "a", input: Order }, async (_input, run) => run.continueAsNew({ orderId: "1" }));

  //! [promise.error.wrong-data] TS2322
  new CardDeclined({ /*!*/last4: 4242 });
  //= twin
  new CardDeclined({ last4: "4242" });

  //! [promise.error.misspelled-data-field] TS2551
  new CardDeclined({ last4: "4242" }).data./*!*/last5;
  //= twin
  new CardDeclined({ last4: "4242" }).data.last4;

  //! [promise.tool.wrong-output] TS2322
  defineTool({ name: "a", input: Order, output: Receipt }, () => ({ /*!*/receiptId: 1 }));
  //= twin
  defineTool({ name: "a", input: Order, output: Receipt }, () => ({ receiptId: "1" }));

  //! [promise.tool.literal-output] TS2322
  defineTool({ name: "a", input: Order, output: State }, (input) => ({ /*!*/state: input.orderId === "" ? "opened" : "shut" }));
  //= twin
  defineTool({ name: "a", input: Order, output: State }, (input) => ({ state: input.orderId === "" ? "open" : "shut" }));

  //! [promise.client.misspelled-option] TS2561
  createClient({ /*!*/apiURL: "https://api.example.com" });
  //= twin
  createClient({ apiUrl: "https://api.example.com" });

  //! [promise.job.literal-output] TS2322
  defineJob({ slug: "a", input: Order, output: State }, (input) => ({ /*!*/state: input.orderId === "" ? "opened" : "shut" }));
  //= twin
  defineJob({ slug: "a", input: Order, output: State }, (input) => ({ state: input.orderId === "" ? "open" : "shut" }));

  //! [promise.tool.missing-output-field] TS2322
  defineTool({ name: "a", input: Order, output: Receipt }, () => /*!*/({}));
  //= twin
  defineTool({ name: "a", input: Order, output: Receipt }, () => ({ receiptId: "1" }));

  //! [promise.tool.misspelled-input-field] TS2551
  defineTool({ name: "a", input: Order, output: Receipt }, (input) => ({ receiptId: input./*!*/orderID }));
  //= twin
  defineTool({ name: "a", input: Order, output: Receipt }, (input) => ({ receiptId: input.orderId }));

  //! [promise.tool.wrong-input] TS2322
  lookUp.run({ /*!*/orderId: 1 }, { assignmentId: "a", attempt: 1, deadline: undefined, idempotencyKey: "k", runId: "r", signal: ctx.signal });
  //= twin
  lookUp.run({ orderId: "1" }, { assignmentId: "a", attempt: 1, deadline: undefined, idempotencyKey: "k", runId: "r", signal: ctx.signal });

  //! [promise.test-job.wrong-input] TS2322
  await testJob(sendReceipt, { /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  await testJob(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.test-job.decoded-input] TS2322
  await testJob(remind, { /*!*/minutes: 5 });
  //= twin
  await testJob(remind, { minutes: "5" });

  //! [promise.test-job.workflow] TS2345
  await testJob(reserveStock, /*!*/{ orderId: "1", items: [] });
  //= twin
  await testJob(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.test-tool.wrong-input] TS2322
  await testTool(lookUp, { /*!*/orderId: 1 });
  //= twin
  await testTool(lookUp, { orderId: "1" });

  //! [promise.test-worker.workflow-in-jobs] TS2353
  await testWorker({ /*!*/jobs: [reserveStock] });
  //= twin
  const testing = await testWorker({ jobs: [sendReceipt], tools: [lookUp] });

  //! [promise.test-worker.run.workflow] TS2345
  await testing.run(reserveStock, /*!*/{ orderId: "1", items: [] });
  //= twin
  await testing.run(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.test-worker.run.wrong-input] TS2322
  await testing.run(sendReceipt, { /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  await testing.run(sendReceipt, { orderId: "1", email: "a@example.com" });

  const looked = await testing.call(lookUp, { orderId: "1" });
  if (looked.status === "completed") {
    //! [promise.test-worker.call.misspelled-output] TS2551
    String(looked.output./*!*/receiptIdd);
    //= twin
    String(looked.output.receiptId);
  }

  //! [promise.test-workflow.missing-input] TS2554
  /*!*/testWorkflow(reserveStock);
  //= twin
  testWorkflow(reserveStock, { input: { orderId: "1", items: [] } });

  //! [promise.test-workflow.wrong-input] TS2322
  testWorkflow(reserveStock, { input: { /*!*/orderId: 1, items: [] } });
  //= twin
  testWorkflow(reserveStock, { input: { orderId: "1", items: [] } });

  const test = testWorkflow(checkout, { input: { orderId: "1", email: "a@example.com", last4: "4242", total: 5, items: [] } });

  //! [promise.step.retry.old-name] TS2769
  await step.run("a", () => 1, { retry: { /*!*/max_attempts: 5 } });
  //= twin
  await step.run("a", () => 1, { retry: { maxAttempts: 5 } });

  //! [promise.step.retry.old-seconds] TS2769
  await step.run("a", () => 1, { retry: { /*!*/initialDelaySecs: 5 } });
  //= twin
  await step.run("a", () => 1, { retry: { initialDelay: "5s" } });

  //! [promise.step.retry.wrong-duration] TS2769
  await step.run("a", () => 1, { retry: { /*!*/maxDelay: "5 minutes" } });
  //= twin
  await step.run("a", () => 1, { retry: { maxDelay: "5m" } });

  //! [promise.ctx.memory.ttl-secs] TS2353
  await ctx.memory.set("seen", 1, { /*!*/ttlSecs: 60 });
  //= twin
  await ctx.memory.set("seen", 1, { ttl: "1m" });

  //! [promise.ctx.progress.eta-secs] TS2353
  await ctx.progress(50, "half", { /*!*/etaSecs: 60 });
  //= twin
  await ctx.progress(50, "half", { eta: "1m" });

  //! [promise.ctx.run-token] TS2339
  String(ctx./*!*/runToken);
  //= twin
  String(ctx.idempotencyKey);

  //! [promise.test-workflow.wrong-event-payload] TS2322
  await test.sendEvent(orderApproved({ orderId: "1" }), { /*!*/by: 1 });
  //= twin
  await test.sendEvent(orderApproved({ orderId: "1" }), { by: "ana" });

  //! [promise.test-workflow.wrong-payload-of-a-plain-key] TS2322
  await test.sendEvent({ event: "order.1.signed", schema: z.object({ name: z.string() }) }, { /*!*/name: 1 });
  //= twin
  await test.sendEvent({ event: "order.1.signed", schema: z.object({ name: z.string() }) }, { name: "ana" });

  //! [promise.test-workflow.payload-that-is-no-json] TS2345
  await test.sendEvent({ event: "order.1.signed" }, /*!*/{ at: new Date() });
  //= twin
  await test.sendEvent({ event: "order.1.signed" }, { at: "2030-01-01" });

  //! [promise.test-workflow.event-as-text] TS2345
  await test.sendEvent(/*!*/"order.1.approved", { by: "ana" });
  //= twin
  await test.sendEvent({ event: "order.1.approved" }, { by: "ana" });

  //! [promise.test-workflow.event-without-its-key] TS2741
  await test.sendEvent(/*!*/orderApproved, { by: "ana" });
  //= twin
  await test.sendEvent(orderApproved({ orderId: "1" }), { by: "ana" });

  //! [promise.test-workflow.wrong-child-output] TS2322
  await test.resolveInvoke("receipt", sendReceipt, { output: { /*!*/receiptId: 1 } });
  //= twin
  await test.resolveInvoke("receipt", sendReceipt, { output: { receiptId: "r_1" } });

  //! [promise.test-workflow.child-error-of-another] TS2322
  await test.resolveInvoke("reserve", reserveStock, { /*!*/error: new CardDeclined({ last4: "4242" }) });
  //= twin
  await test.resolveInvoke("charge", chargeCard, { error: new CardDeclined({ last4: "4242" }) });

  //! [promise.test-workflow.child-slug] TS2345
  await test.resolveInvoke("receipt", /*!*/"send-receipt", { output: { receiptId: "r_1" } });
  //= twin
  await test.resolveInvoke("receipt", sendReceipt, { output: { receiptId: "r_1" } });

  const stocked = await testWorkflow(reserveStock, { input: { orderId: "1", items: [] } }).drive();
  //! [promise.test-workflow.misspelled-error-field] TS2551
  String(stocked.error?.data?./*!*/skuu);
  //= twin
  String(stocked.error?.data?.sku);

  const charged = await testJob(chargeCard, { orderId: "1", last4: "4242", total: 5 });
  if (charged.status === "failed") {
    //! [promise.test-job.misspelled-error-field] TS2551
    String(charged.error.data?./*!*/last5);
    //= twin
    String(charged.error.data?.last4);
  }

  //! [promise.client.trigger.unknown-slug] TS2551
  await strait.app.jobs[/*!*/"send-recept"].trigger({ orderId: "1", email: "a@example.com" });
  //= twin
  await strait.app.jobs["send-receipt"].trigger({ orderId: "1", email: "a@example.com" });

  //! [promise.client.trigger.wrong-input] TS2322
  await client.trigger(sendReceipt, { /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.client.trigger.unknown-field] TS2353
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com", /*!*/copy: true });
  //= twin
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.client.trigger.decoded-input] TS2322
  await client.trigger(remind, { /*!*/minutes: 5 });
  //= twin
  await client.trigger(remind, { minutes: "5" });

  //! [promise.client.trigger.slug] TS2345
  await client.trigger(/*!*/"send-receipt", { orderId: "1", email: "a@example.com" });
  //= twin
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" });

  //! [promise.client.trigger.misspelled-option] TS2561
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" }, { /*!*/idempotencykey: "1" });
  //= twin
  await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" }, { idempotencyKey: "1" });

  //! [promise.client.trigger.job-option-of-a-workflow] TS2322
  await client.trigger(reserveStock, { orderId: "1", items: [] }, { /*!*/debounceKey: "1" });
  //= twin
  await client.trigger(reserveStock, { orderId: "1", items: [] }, { concurrencyKey: "1" });

  //! [promise.client.trigger.no-run-yet] TS2339
  (await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" }, { debounceKey: "1" }))./*!*/output;
  //= twin
  (await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" }, { debounceKey: "1" })).started;

  //! [promise.client.trigger-many.wrong-input] TS2322
  await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }, { /*!*/orderId: 1, email: "a@example.com" }]);
  //= twin
  await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }, { orderId: "2", email: "a@example.com" }]);

  //! [promise.client.trigger-many.one-input] TS2353
  await client.triggerMany(sendReceipt, { /*!*/orderId: "1", email: "a@example.com" });
  //= twin
  await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }]);

  //! [promise.client.trigger-many.one-key-for-all] TS2322
  await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }], { /*!*/idempotencyKey: "1" });
  //= twin
  await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }], { idempotencyKeys: ["1"] });

  //! [promise.client.trigger-many.job-option-of-a-workflow] TS2741
  await client.triggerMany(reserveStock, [{ orderId: "1", items: [] }], { /*!*/startAt: new Date() });
  //= twin
  await client.triggerMany(reserveStock, [{ orderId: "1", items: [] }], { priority: 1 });

  //! [promise.client.trigger-many.no-run-yet] TS2339
  (await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }], { batchKey: "1" }))[0]?./*!*/output;
  //= twin
  (await client.triggerMany(sendReceipt, [{ orderId: "1", email: "a@example.com" }], { batchKey: "1" }))[0]?.started;

  //! [promise.client.run.status-is-not-one] TS2367
  /*!*/(await client.run(sendReceipt, RunId("run_1")).status()) === "done";
  //= twin
  (await client.run(sendReceipt, RunId("run_1")).status()) === "completed";

  //! [promise.client.run.replay-keeps-the-types] TS2551
  (await (await client.run(sendReceipt, RunId("run_1")).replay()).output())./*!*/receiptID;
  //= twin
  (await (await client.run(sendReceipt, RunId("run_1")).replay()).output()).receiptId;

  //! [promise.workflow.ctx.changes-in-a-run] TS2339
  defineWorkflow({ slug: "a", input: Order }, async (_input, _step, run) => String(run./*!*/attempt));
  //= twin
  defineWorkflow({ slug: "a", input: Order }, async (_input, _step, run) => run.runId);

  //! [promise.client.trigger-and-wait.misspelled-output-field] TS2551
  (await (await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" })).output())./*!*/receiptID;
  //= twin
  (await (await client.trigger(sendReceipt, { orderId: "1", email: "a@example.com" })).output()).receiptId;

  //! [promise.client.run.unchecked-result] TS2339
  (await client.run(sendReceipt, RunId("run_1")).result())./*!*/output;
  //= twin
  (await client.run(sendReceipt, RunId("run_1")).result()).ok;

  //! [promise.client.workflow-trigger.wrong-input] TS2322
  await client.trigger(reserveStock, { /*!*/orderId: 1, items: [] });
  //= twin
  await client.trigger(reserveStock, { orderId: "1", items: [] });

  //! [promise.client.app.wrong-input] TS2322
  await strait.app.workflows["reserve-stock"].trigger({ /*!*/orderId: 1, items: [] });
  //= twin
  await strait.app.workflows["reserve-stock"].trigger({ orderId: "1", items: [] });

  //! [promise.client.app.workflow-in-jobs] TS2339
  await strait.app.jobs./*!*/checkout.run(RunId("run_1")).output();
  //= twin
  await strait.app.workflows.checkout.run(RunId("run_1")).output();

  //! [promise.client.app.no-type] TS2339
  client.app./*!*/jobs;
  //= twin
  strait.app.jobs;

  //! [promise.client.app.a-job-as-type] TS2739
  createClient</*!*/typeof sendReceipt>();
  //= twin
  createClient<App>();

  //! [promise.client.send-event.misspelled-event] TS2345
  await client.sendEvent(/*!*/"order.o_1.aproved", { by: "ana" });
  //= twin
  await client.sendEvent(orderApproved({ orderId: "o_1" }), { by: "ana" });

  //! [promise.client.send-event.wrong-payload] TS2322
  await client.sendEvent(orderApproved({ orderId: "o_1" }), { /*!*/by: 1 });
  //= twin
  await client.sendEvent(orderApproved({ orderId: "o_1" }), { by: "ana" });

  //! [promise.job.one-way-output] TS2375
  defineJob({ slug: "a", input: Order, /*!*/output: OneWay }, () => ({ size: 1 }));
  //= twin
  defineJob({ slug: "a", input: Order, output: TwoWay }, () => ({ size: 1 }));

  //! [promise.workflow.one-way-output] TS2375
  defineWorkflow({ slug: "a", input: Order, /*!*/output: OneWay }, () => ({ size: 1 }));
  //= twin
  defineWorkflow({ slug: "a", input: Order, output: TwoWay }, () => ({ size: 1 }));

  //! [promise.app.two-jobs-of-one-slug] TS2353
  defineApp({ /*!*/jobs: [sendReceipt, defineJob({ slug: "send-receipt", input: Order }, () => null)] });
  //= twin
  defineApp({ jobs: [sendReceipt, defineJob({ slug: "send-copy", input: Order }, () => null)] });

  //! [promise.app.two-events-of-one-key] TS2353
  defineApp({ /*!*/events: [orderApproved, defineEvent("order.{orderId}.approved", Order)] });
  //= twin
  defineApp({ events: [orderApproved, defineEvent("order.{orderId}.refused", Order)] });

  //! [promise.app.workflow-in-jobs] TS2353
  defineApp({ /*!*/jobs: [checkout] });
  //= twin
  defineApp({ workflows: [checkout] });

  //! [promise.app.job-in-workflows] TS2353
  defineApp({ /*!*/workflows: [sendReceipt] });
  //= twin
  defineApp({ jobs: [sendReceipt] });

  //! [promise.serve.workflow-in-jobs] TS2353
  serve({ /*!*/jobs: [sendReceipt, checkout] });
  //= twin
  serve({ jobs: [sendReceipt], workflows: [checkout] });

  //! [promise.app.event-written-in-the-list] TS2339
  defineApp({ events: [defineEvent("day-closed", Order)] }).events[0]./*!*/kee;
  //= twin
  defineApp({ events: [defineEvent("day-closed", Order)] }).events[0].key satisfies "day-closed";

  //! [promise.serve.misspelled-option] TS2561
  serve({ jobs: [sendReceipt], /*!*/signingsecret: "whsec" });
  //= twin
  serve({ jobs: [sendReceipt], signingSecret: "whsec" });

  //! [promise.worker.workflow-in-jobs] TS2353
  createWorker({ /*!*/jobs: [checkout] });
  //= twin
  createWorker({ workflows: [checkout] });

  //! [promise.worker.job-in-workflows] TS2353
  createWorker({ /*!*/workflows: [sendReceipt] });
  //= twin
  createWorker({ jobs: [sendReceipt] });

  //! [promise.client.old-api-url] TS2353
  createClient({ /*!*/baseUrl: "https://api.example.com" });
  //= twin
  createClient({ apiUrl: "https://api.example.com" });

  //! [promise.client.old-timeout] TS2561
  createClient({ /*!*/timeoutMs: 1000 });
  //= twin
  createClient({ timeout: 1000 });

  //! [promise.client.wrong-duration] TS2322
  createClient({ /*!*/timeout: "30 seconds" });
  //= twin
  createClient({ timeout: "30s" });

  //! [promise.client.old-attempts] TS2353
  createClient({ retry: { /*!*/attempts: 3 } });
  //= twin
  createClient({ retry: { maxRetries: 3 } });

  //! [promise.client.wait-for-run.old-interval] TS2353
  await client.waitForRun(RunId("run_1"), { /*!*/intervalMs: 1000 });
  //= twin
  await client.waitForRun(RunId("run_1"), { pollInterval: "1s" });

  //! [promise.client.wait-for-run.wrong-duration] TS2322
  await client.waitForRun(RunId("run_1"), { /*!*/timeout: "5min" });
  //= twin
  await client.waitForRun(RunId("run_1"), { timeout: "5m" });

  //! [promise.client.subscribe.rest-name] TS2551
  for await (const message of client.subscribe(RunId("run_1"))) message./*!*/run_id;
  //= twin
  for await (const message of client.subscribe(RunId("run_1"))) message.runId;

  //! [promise.serve.old-secret] TS2353
  serve({ jobs: [], /*!*/secret: "whsec_1" });
  //= twin
  serve({ jobs: [], signingSecret: "whsec_1" });

  //! [promise.worker.old-heartbeat] TS2561
  createWorker({ jobs: [], /*!*/heartbeatIntervalMs: 1000 });
  //= twin
  createWorker({ jobs: [], heartbeatInterval: "1s" });

  //! [promise.worker.old-reconnect-delay] TS2561
  createWorker({ jobs: [], reconnect: { /*!*/maxDelayMs: 1000 } });
  //= twin
  createWorker({ jobs: [], reconnect: { maxDelay: "1s" } });

  //! [promise.workflow.old-call-timeout] TS2353
  defineWorkflow({ slug: "a", /*!*/timeoutMs: 1000 }, async () => 1);
  //= twin
  defineWorkflow({ slug: "a", callTimeout: "1s" }, async () => 1);

  //! [promise.workflow.wrong-duration] TS2322
  defineWorkflow({ slug: "a", /*!*/runTimeout: "1 day" }, async () => 1);
  //= twin
  defineWorkflow({ slug: "a", runTimeout: "1d" }, async () => 1);

  //! [promise.job.wrong-duration] TS2322
  defineJob({ slug: "a", input: Order, /*!*/attemptTimeout: "5 minutes" }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order, attemptTimeout: "5m" }, async () => 1);

  //! [promise.job.wrong-retry-field] TS2561
  defineJob({ slug: "a", input: Order, retry: { /*!*/maxAttempt: 5 } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order, retry: { maxAttempts: 5 } }, async () => 1);

  //! [promise.job.rate-limit-without-window] TS2741
  defineJob({ slug: "a", input: Order, /*!*/rateLimit: { limit: 5 } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order, rateLimit: { limit: 5, per: "1m" } }, async () => 1);

  //! [promise.job.debounce-and-batch] TS2322
  defineJob({ slug: "a", input: Order, debounce: "10s", /*!*/batch: { window: "10s" } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order, debounce: "10s" }, async () => 1);

  //! [promise.job.schedule.wrong-input] TS2322
  defineJob({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { /*!*/orderId: 1 } } } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { orderId: "1" } } } }, async () => 1);

  //! [promise.job.schedule.without-input] TS2322
  defineJob({ slug: "a", input: Order, schedules: { /*!*/nightly: { cron: "@daily" } } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: Order.optional(), schedules: { nightly: { cron: "@daily" } } }, async () => 1);

  //! [promise.job.schedule.input-as-the-code-has-it] TS2322
  defineJob({ slug: "a", input: TwoWay, schedules: { nightly: { cron: "@daily", input: { /*!*/size: 1 } } } }, async () => 1);
  //= twin
  defineJob({ slug: "a", input: TwoWay, schedules: { nightly: { cron: "@daily", input: { size: "1" } } } }, async () => 1);

  //! [promise.workflow.schedule.wrong-input] TS2322
  defineWorkflow({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { /*!*/orderId: 1 } } } }, async () => 1);
  //= twin
  defineWorkflow({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { orderId: "1" } } } }, async () => 1);

  //! [promise.job.batch.one-input] TS2339
  defineJob({ slug: "a", input: Order, batch: { window: "10s" } }, async (inputs) => inputs./*!*/orderId);
  //= twin
  defineJob({ slug: "a", input: Order, batch: { window: "10s" } }, async (inputs) => inputs.map((input) => input.orderId));

  //! [promise.client.trigger.batch-may-give-no-run] TS2339
  (await client.trigger(collected, { orderId: "1" }))./*!*/id;
  //= twin
  (await client.trigger(remind, { minutes: "1" })).id;

  //! [promise.register.url-and-worker] TS2345
  await register(client, app, /*!*/{ url: "https://a.example.com", worker: true });
  //= twin
  await register(client, app, { worker: true });

  //! [promise.register.no-url] TS2345
  await register(client, app, /*!*/{});
  //= twin
  await register(client, app, { url: "https://a.example.com" });

  //! [promise.register.activate-of-a-worker] TS2345
  await register(client, app, /*!*/{ worker: true, activate: true });
  //= twin
  await register(client, app, { url: "https://a.example.com", activate: true });

  //! [promise.register.one-job] TS2345
  await register(client, /*!*/remind, { worker: true });
  //= twin
  await register(client, defineApp({ jobs: [remind] }), { worker: true });

  //! [promise.tool.old-describe] TS2353
  defineTool({ name: "a", input: Order, output: Order, /*!*/describe: "Finds an order." }, (input) => input);
  //= twin
  defineTool({ name: "a", input: Order, output: Order, description: "Finds an order." }, (input) => input);

  //! [promise.serve.cloudflare.old-secret] TS2345
  toCloudflareHandler(/*!*/(env: { readonly SECRET: string }) => ({ jobs: [], secret: env.SECRET }));
  //= twin
  toCloudflareHandler((env: { readonly SECRET: string }) => ({ jobs: [], signingSecret: env.SECRET }));

  //! [promise.check-deploy.misspelled-option] TS2561
  await checkDeploy(client, defineApp({ workflows: [checkout] }), { /*!*/ignoreWorkflow: ["billing"] });
  //= twin
  await checkDeploy(client, defineApp({ workflows: [checkout] }), { ignoreWorkflows: ["billing"] });

  //! [promise.check-deploy.wrong-duration] TS2322
  await checkDeploy(client, defineApp({ workflows: [checkout] }), { /*!*/timeout: "10 seconds" });
  //= twin
  await checkDeploy(client, defineApp({ workflows: [checkout] }), { timeout: "10s" });

  //! [promise.check-deploy.wrong-result] TS2367
  (await checkDeploy(client, defineApp({ workflows: [checkout] }))).runs.filter((run) => /*!*/run.result === "safe");
  //= twin
  (await checkDeploy(client, defineApp({ workflows: [checkout] }))).runs.filter((run) => run.result === "ok");

  //! [promise.check-deploy.wrong-unchecked] TS2322
  await runCheckDeploy(client, defineApp({ workflows: [checkout] }), { /*!*/unchecked: "ignore" });
  //= twin
  await runCheckDeploy(client, defineApp({ workflows: [checkout] }), { unchecked: "warn" });

  //! [promise.testing.from-run.plain-id] TS2322
  await testWorkflow.fromRun(checkout, { client, /*!*/runId: "run_1" });
  //= twin
  await testWorkflow.fromRun(checkout, { client, runId: RunId("run_1") });

  //! [promise.testing.from-run.missing-input] TS2345
  await testWorkflow.fromRun(checkout, /*!*/{ journal: [] });
  //= twin
  await testWorkflow.fromRun(checkout, { journal: [], input: { orderId: "o_1", email: "a@example.com", last4: "4242", total: 1, items: [] } });
};
