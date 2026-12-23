import { expect, test } from "bun:test";
import { testWorkflow } from "@strait/ts/testing";
import { renewSubscription, subscriptionCancelled } from "../src/workflows";

test("a working card renews", async () => {
  const run = testWorkflow(renewSubscription, { input: { subscriptionId: "sub_1", cardOk: true } });
  expect(await run.drive()).toMatchObject({ status: "completed", output: { status: "renewed" } });
});

test("a card refused three times cancels, a day apart", async () => {
  const run = testWorkflow(renewSubscription, { input: { subscriptionId: "sub_1", cardOk: false } });
  expect((await run.drive()).status).toBe("waiting");
  expect((await run.advance("1d")).status).toBe("waiting");
  expect(await run.advance("1d")).toMatchObject({ status: "completed", output: { status: "cancelled" } });
});

test("a cancel while waiting stops the renewal", async () => {
  const run = testWorkflow(renewSubscription, { input: { subscriptionId: "sub_1", cardOk: false } });
  await run.drive();
  expect(await run.sendEvent(subscriptionCancelled({ subscriptionId: "sub_1" }), { reason: "too expensive" })).toMatchObject({
    status: "completed",
    output: { status: "cancelled_by_user" },
  });
});
