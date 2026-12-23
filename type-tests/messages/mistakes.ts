/**
 * T8: 18 mistakes a customer makes often. `bun run check:types --write` saves what the compiler says of each in
 * `saved.md`, and the check fails when a text changes or is too long to read.
 */
import { CardDeclined, checkout, reserveStock, sendReceipt } from "@shop/jobs";
import { createClient, defineApp, defineError, defineJob, defineWorkflow, register, type RunContext, type Step } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { z } from "zod";

declare const step: Step;
declare const ctx: RunContext;

//# a job without an input schema
export const noInput = defineJob({ slug: "a" }, async () => null);

//# an output that does not match the schema
export const wrongOutput = defineJob({ slug: "a", input: z.object({}), output: z.object({ id: z.string() }) }, async () => ({ id: 1 }));

//# a misspelled option of a job
export const wrongOption = defineJob({ slug: "a", inputs: z.object({}) }, async () => null);

//# the input of a job without a field
export const missingField = testJob(sendReceipt, { orderId: "o_1" });

//# the input of a child workflow with a wrong type
export const wrongChild = step.invoke("reserve", reserveStock, { orderId: 1, items: [] });

//# a workflow given to a function that takes a job
export const notAJob = testJob(checkout, {});

//# a duration written in words
export const words = step.sleep("wait", "3 days");

//# a test of a workflow without its input
export const noTestInput = testWorkflow(checkout);

//# an error thrown without its data
export const noData = new CardDeclined();

//# a declared error with a wrong option
export const wrongRetry = defineError("late", { retry: 3 });

//# a misspelled option of the client
export const wrongUrl = createClient({ apiURL: "https://api.strait.dev" });

//# a workflow in the list of jobs
export const wrongList = serve({ jobs: [checkout] });

//# a slug given to trigger in place of a job
export const slugOfAJob = createClient().trigger("send-receipt", { orderId: "o_1", email: "a@example.com" });

//# a job option in the trigger of a workflow
export const jobOption = createClient().trigger(reserveStock, { orderId: "o_1", items: [] }, { tags: { from: "web" } });

//# a client that was given a job in place of the type of an app
export const jobAsApp = createClient<typeof sendReceipt>();

//# a job with a debounce window and a batch
export const twoWindows = defineJob({ slug: "a", input: z.object({}), debounce: "10s", batch: { window: "10s" } }, async () => null);

//# a schedule without its input
export const noInputOfSchedule = defineJob({ slug: "a", input: z.object({ id: z.string() }), schedules: { nightly: { cron: "@daily" } } }, async () => null);

//# an app registered for serve() and for a worker
export const twoPlaces = register(createClient(), defineApp({ jobs: [sendReceipt] }), { url: "https://a.example.com", worker: true });

export const used = [ctx, defineWorkflow];
