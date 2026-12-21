import { expect, test } from "bun:test";
import { testWorkflow } from "@strait/ts/testing";
import { CardDeclined } from "../src/errors";
import { chargeCard, checkout, reserveStock } from "../src/workflows";
import { runWithChildren } from "./shared/children";

const children = [chargeCard, reserveStock] as never[];

test("the workflows have their slugs", () => {
  expect([chargeCard, reserveStock, checkout].map((workflow) => (workflow as { name: string }).name)).toEqual([
    "charge-card",
    "reserve-stock",
    "checkout",
  ]);
});

test("card_declined is a declared error that is not retried", async () => {
  const run = testWorkflow(chargeCard as never, { input: { orderId: "o_1", last4: "0000" } } as never) as ReturnType<
    typeof testWorkflow
  >;
  const outcome = await run.drive();
  expect(outcome.status).toBe("failed");
  expect(outcome.error?.type).toBe("card_declined");
  expect(outcome.error?.retry).toBe(false);
  expect(outcome.error?.data).toEqual({ last4: "0000" });
  const error = new (CardDeclined as unknown as new (data: { last4: string }) => Error & { _tag: string })({ last4: "0000" });
  expect(error._tag).toBe("card_declined");
});

test("a good card pays, with both children run at the same time", async () => {
  const outcome = await runWithChildren(checkout as never, { orderId: "o_1", last4: "4242" }, children);
  expect(outcome.status).toBe("completed");
  expect(outcome.output).toEqual({ status: "paid", chargeId: "ch_o_1" });
});

test("a declined card is caught by checkout", async () => {
  const outcome = await runWithChildren(checkout as never, { orderId: "o_2", last4: "0000" }, children);
  expect(outcome.status).toBe("completed");
  expect(outcome.output).toEqual({ status: "declined", last4: "0000" });
});

test("checkout starts both children before either ends", async () => {
  const run = testWorkflow(checkout as never, { input: { orderId: "o_3", last4: "4242" } } as never) as ReturnType<
    typeof testWorkflow
  >;
  const outcome = await run.drive();
  expect(outcome.waits.filter((wait) => wait.kind === "invoke")).toHaveLength(2);
});
