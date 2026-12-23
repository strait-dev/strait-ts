import { testJob, testWorkflow } from "@strait/ts/testing";
import { expect, test } from "bun:test";

import { CardDeclined, chargeCard, checkout, orderApproved, reserveStock, sendReceipt } from "../src/index.js";

const order = {
  orderId: "o_1",
  email: "ada@example.com",
  last4: "4242",
  total: 2000,
  items: [{ sku: "tea", quantity: 1 }],
};

test("a receipt has the id of its order", async () => {
  const result = await testJob(sendReceipt, { orderId: "o_1", email: "ada@example.com" });
  if (result.status !== "completed") {
    throw new Error(result.error.message);
  }
  //=> [test-job.output] result.output: { receiptId: string }
  expect(result.output.receiptId).toBe("rcpt_o_1");
});

test("a declined card fails the job with its declared error", async () => {
  const result = await testJob(chargeCard, { orderId: "o_1", last4: "0000", total: 5 });
  if (result.status !== "failed") {
    throw new Error("the card was charged");
  }
  const { data } = result.error;
  //=> [test-job.error.data] data: { last4: string } | undefined
  expect(result.error).toMatchObject({ type: "card_declined", retry: false });
  expect(data).toEqual({ last4: "0000" });
});

test("a sold-out item fails the reservation", async () => {
  const outcome = await testWorkflow(reserveStock, {
    input: { orderId: "o_1", items: [{ sku: "tea", quantity: 101 }] },
    retry: { maxAttempts: 1 },
  }).drive();
  expect(outcome.status).toBe("dead_letter");
  const data = outcome.error?.data;
  //=> [test-workflow.error.data] data: { readonly sku: string; readonly left: number } | undefined
  expect(data).toEqual({ sku: "tea", left: 100 });
});

test("a large order ships after a person approves it", async () => {
  const run = testWorkflow(checkout, { input: order });
  await run.drive();
  await run.resolveInvoke("reserve", reserveStock, { output: { reservationId: "res_1" } });
  await run.sendEvent(orderApproved({ orderId: "o_1" }), { by: "ana" });
  await run.resolveInvoke("charge", chargeCard, { output: { chargeId: "ch_1", total: 2000 } });
  await run.advance("1m");
  const outcome = await run.resolveInvoke("picked-up", sendReceipt, { label: "receipt", output: { receiptId: "rcpt_1" } });
  const { output } = outcome;
  //=> [test-workflow.output] output: { status: "shipped" | "sold-out" | "declined" | "refused"; receiptId?: string } | undefined
  expect(outcome.status).toBe("completed");
  expect(output).toEqual({ status: "shipped", receiptId: "rcpt_1" });
});

test("an order whose card is declined ends as declined", async () => {
  const run = testWorkflow(checkout, { input: { ...order, total: 5 } });
  await run.drive();
  await run.resolveInvoke("reserve", reserveStock, { output: { reservationId: "res_1" } });
  const { output } = await run.resolveInvoke("charge", chargeCard, { error: new CardDeclined({ last4: "4242" }) });
  expect(output).toEqual({ status: "declined" });
});
