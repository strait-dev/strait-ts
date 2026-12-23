import { expect, test } from "bun:test";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { CardDeclined, chargeCard, sendReceipt } from "./jobs";
import { approved, checkout } from "./workflows";

const order = {
  orderId: "o_1",
  email: "ada@example.com",
  last4: "4242",
  cents: 1000,
};

test("a paid order is charged and gets a receipt", async () => {
  const run = testWorkflow(checkout, { input: order });
  expect((await run.drive()).status).toBe("waiting");
  await run.resolveInvoke("charge", chargeCard, {
    output: { chargeId: "ch_1" },
  });
  expect(
    await run.resolveInvoke("receipt", sendReceipt, {
      output: { sentTo: order.email },
    })
  ).toMatchObject({
    status: "completed",
    output: { status: "paid", chargeId: "ch_1" },
  });
});

test("a large order waits for an approval", async () => {
  const run = testWorkflow(checkout, { input: { ...order, cents: 200_000 } });
  await run.drive();
  const outcome = await run.sendEvent(approved({ orderId: "o_1" }), {
    by: "ana",
  });
  expect(outcome.waits.map((wait) => wait.kind)).toEqual(["invoke"]);
});

test("a large order that nobody approves expires", async () => {
  const run = testWorkflow(checkout, { input: { ...order, cents: 200_000 } });
  await run.drive();
  expect(await run.advance("3d")).toMatchObject({
    status: "completed",
    output: { status: "expired" },
  });
});

test("a declined card ends the checkout", async () => {
  const run = testWorkflow(checkout, { input: order });
  await run.drive();
  const outcome = await run.resolveInvoke("charge", chargeCard, {
    error: new CardDeclined({ last4: "0000" }),
  });
  expect(outcome).toMatchObject({
    status: "completed",
    output: { status: "declined", last4: "0000" },
  });
});

test("the jobs", async () => {
  expect(
    await testJob(sendReceipt, { orderId: "o_1", email: order.email })
  ).toMatchObject({
    status: "completed",
    output: { sentTo: order.email },
  });
  expect(await testJob(chargeCard, { ...order, last4: "0000" })).toMatchObject({
    status: "failed",
  });
});
