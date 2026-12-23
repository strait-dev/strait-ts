import { expect, test } from "bun:test";
import { testWorkflow } from "@strait/ts/testing";
import { CardDeclined } from "../src/errors";
import { chargeCard, checkout, reserveStock } from "../src/workflows";

/** Starts a checkout. It must wait for both children at once: an answer comes only from this test. */
const start = async (orderId: string, last4: string) => {
  const run = testWorkflow(checkout, { input: { orderId, last4 } });
  const outcome = await run.drive();
  const invokes = outcome.waits.filter((wait) => wait.kind === "invoke");
  const stepOf = (slug: string) => {
    const step = invokes.find((wait) => wait.target.slug === slug)?.step;
    if (step === undefined) {
      throw new Error(`checkout does not wait for ${slug}, but for ${JSON.stringify(outcome.waits)}`);
    }
    return step;
  };
  return { run, invokes, charge: stepOf("charge-card"), reserve: stepOf("reserve-stock") };
};

test("the workflows have their slugs", () => {
  expect([chargeCard.slug, reserveStock.slug, checkout.slug]).toEqual(["charge-card", "reserve-stock", "checkout"]);
});

test("card_declined is a declared error that is not retried", async () => {
  const outcome = await testWorkflow(chargeCard, { input: { orderId: "o_1", last4: "0000" } }).drive();
  expect(outcome).toMatchObject({
    status: "failed",
    error: { type: "card_declined", retry: false, data: { last4: "0000" } },
  });
  expect(new CardDeclined({ last4: "0000" })).toBeInstanceOf(Error);
});

test("the children give their outputs", async () => {
  expect(await testWorkflow(chargeCard, { input: { orderId: "o_1", last4: "4242" } }).drive()).toMatchObject({
    status: "completed",
    output: { chargeId: "ch_o_1" },
  });
  expect(await testWorkflow(reserveStock, { input: { orderId: "o_1" } }).drive()).toMatchObject({
    status: "completed",
    output: { reserved: true },
  });
});

test("checkout starts both children before either ends, with their inputs", async () => {
  const { invokes } = await start("o_3", "4242");
  expect(invokes).toHaveLength(2);
  expect(invokes.find((wait) => wait.target.slug === "charge-card")?.input).toEqual({ orderId: "o_3", last4: "4242" });
  expect(invokes.find((wait) => wait.target.slug === "reserve-stock")?.input).toEqual({ orderId: "o_3" });
});

test("a good card pays", async () => {
  const { charge, reserve, run } = await start("o_1", "4242");
  await run.resolveInvoke(charge, chargeCard, { output: { chargeId: "ch_o_1" } });
  const outcome = await run.resolveInvoke(reserve, reserveStock, { output: { reserved: true } });
  expect(outcome).toMatchObject({ status: "completed", output: { status: "paid", chargeId: "ch_o_1" } });
});

test("a declined card is caught by checkout", async () => {
  const { charge, reserve, run } = await start("o_2", "0000");
  await run.resolveInvoke(reserve, reserveStock, { output: { reserved: true } });
  const outcome = await run.resolveInvoke(charge, chargeCard, { error: new CardDeclined({ last4: "0000" }) });
  expect(outcome).toMatchObject({ status: "completed", output: { status: "declined", last4: "0000" } });
});
