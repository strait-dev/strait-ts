/**
 * T2 for the Promise API: wrong code that must not compile, each with a correct twin. How to read and add a case:
 * `type-tests/README.md`.
 */
import { CardDeclined, checkout, orderApproved, reserveStock, sendReceipt } from "@shop/jobs";
import { createClient, defineApp, defineEvent, defineJob, defineTool, defineWorkflow, JobId, register, type RunContext, RunId, type Step, type StraitClient, WorkflowId } from "@strait/ts";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { serve } from "@strait/ts/serve";
import { createWorker } from "@strait/ts/worker";
import { Schema } from "effect";
import { z } from "zod";

declare const step: Step;
declare const ctx: RunContext;
declare const client: StraitClient;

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

  //! [promise.ctx.wait-for-event.bare-key] TS2345
  await ctx.waitForEvent(/*!*/"order.o_1.approved");
  //= twin
  await ctx.waitForEvent(orderApproved({ orderId: "o_1" }));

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

  //! [promise.ctx.spawn.timeout-without-wait] TS2345
  await ctx.spawn(sendReceipt, { orderId: "1", email: "a@example.com" }, /*!*/{ timeout: "1m" });
  //= twin
  await ctx.spawn(sendReceipt, { orderId: "1", email: "a@example.com" }, { waitForRun: true, timeout: "1m" });

  //! [promise.ctx.continue.wrong-input] TS2322
  defineJob({ slug: "a", input: Order }, async (_input, run) => run.continue({ /*!*/orderId: 1 }));
  //= twin
  defineJob({ slug: "a", input: Order }, async (_input, run) => run.continue({ orderId: "1" }));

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

  //! [promise.test-workflow.missing-input] TS2554
  /*!*/testWorkflow(reserveStock);
  //= twin
  testWorkflow(reserveStock, { input: { orderId: "1", items: [] } });

  //! [promise.test-workflow.wrong-input] TS2322
  testWorkflow(reserveStock, { input: { /*!*/orderId: 1, items: [] } });
  //= twin
  testWorkflow(reserveStock, { input: { orderId: "1", items: [] } });

  //! [promise.test-workflow.wrong-event-payload] TS2322
  await testWorkflow(reserveStock, { input: { orderId: "1", items: [] } }).sendEvent(orderApproved({ orderId: "1" }).event, { /*!*/by: 1 });
  //= twin
  await testWorkflow(reserveStock, { input: { orderId: "1", items: [] } }).sendEvent(orderApproved({ orderId: "1" }).event, { by: "ana" });

  //! [promise.client.trigger.unknown-slug] TS2345
  await client.jobs.trigger({ path: { job_id: JobId(/*!*/"send-recept") }, body: { payload: { orderId: "1", email: "a@example.com" } } });
  //= twin
  await client.jobs.trigger({ path: { job_id: JobId("send-receipt") }, body: { payload: { orderId: "1", email: "a@example.com" } } });

  //! [promise.client.trigger.wrong-input] TS2322
  await client.jobs.trigger({ path: { job_id: JobId("send-receipt") }, body: { payload: { /*!*/orderId: 1, email: "a@example.com" } } });
  //= twin
  await client.jobs.trigger({ path: { job_id: JobId("send-receipt") }, body: { payload: { orderId: "1", email: "a@example.com" } } });

  //! [promise.client.trigger-and-wait.misspelled-output-field] TS2551
  (await client.triggerAndWait({ path: { job_id: JobId("send-receipt") }, body: {} })).result?./*!*/receiptID;
  //= twin
  (await client.triggerAndWait({ path: { job_id: JobId("send-receipt") }, body: {} })).result?.receiptId;

  //! [promise.client.workflow-trigger.wrong-input] TS2322
  await client.workflows.trigger({ path: { workflow_id: WorkflowId(checkout.slug) }, body: { payload: { /*!*/orderId: 1 } } });
  //= twin
  await client.workflows.trigger({ path: { workflow_id: WorkflowId(checkout.slug) }, body: { payload: { orderId: "1" } } });

  //! [promise.client.send-event.misspelled-event] TS2322
  await client.events.send({ body: { /*!*/key: "order.o_1.aproved", payload: { by: "ana" } } });
  //= twin
  await client.events.send({ body: { key: orderApproved({ orderId: "o_1" }).event, payload: { by: "ana" } } });

  //! [promise.client.send-event.wrong-payload] TS2322
  await client.events.send({ body: { key: orderApproved({ orderId: "o_1" }).event, payload: { /*!*/by: 1 } } });
  //= twin
  await client.events.send({ body: { key: orderApproved({ orderId: "o_1" }).event, payload: { by: "ana" } } });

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

  //! [promise.register.old-call-timeout] TS2353
  await register(client, { url: "https://a.example.com", workflows: [{ slug: "a", /*!*/timeoutMs: 1000 }] });
  //= twin
  await register(client, { url: "https://a.example.com", workflows: [{ slug: "a", callTimeout: "1s" }] });

  //! [promise.register.wrong-duration] TS2322
  await register(client, { url: "https://a.example.com", workflows: [{ slug: "a", /*!*/runTimeout: "1 day" }] });
  //= twin
  await register(client, { url: "https://a.example.com", workflows: [{ slug: "a", runTimeout: "1d" }] });

  //! [promise.tool.old-describe] TS2353
  defineTool({ name: "a", input: Order, output: Order, /*!*/describe: "Finds an order." }, (input) => input);
  //= twin
  defineTool({ name: "a", input: Order, output: Order, description: "Finds an order." }, (input) => input);

  //! [promise.serve.cloudflare.old-secret] TS2345
  toCloudflareHandler(/*!*/(env: { readonly SECRET: string }) => ({ jobs: [], secret: env.SECRET }));
  //= twin
  toCloudflareHandler((env: { readonly SECRET: string }) => ({ jobs: [], signingSecret: env.SECRET }));
};
