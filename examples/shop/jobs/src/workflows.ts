import { defineWorkflow } from "@strait/ts";
import { Schema } from "effect";
import { z } from "zod";

import { CardDeclined, CourierDown, OutOfStock } from "./errors.js";
import { OrderApproved, orderApproved } from "./events.js";
import { chargeCard, sendReceipt } from "./jobs.js";

const Item = z.object({ sku: z.string(), quantity: z.number() });
const Order = z.object({
  orderId: z.string(),
  email: z.string(),
  last4: z.string(),
  total: z.number(),
  items: z.array(Item),
});

/** Reserves the items of an order, or fails with the first one that is sold out. */
export const reserveStock = defineWorkflow(
  {
    name: "reserve-stock",
    input: z.object({ orderId: z.string(), items: z.array(Item) }),
    output: z.object({ reservationId: z.string() }),
    errors: [OutOfStock],
  },
  async (input, step) => {
    //=> [workflow.input] input: { orderId: string; items: { sku: string; quantity: number }[] }
    for (const item of input.items) {
      await step.run("reserve", () => {
        if (item.quantity > 100) {
          throw new OutOfStock({ sku: item.sku, left: 100 });
        }
        return item.sku;
      });
    }
    return { reservationId: `res_${input.orderId}` };
  }
);

/** Takes an order from stock to receipt. */
export const checkout = defineWorkflow(
  {
    name: "checkout",
    input: Order,
    output: Schema.Struct({
      status: Schema.Literals(["shipped", "sold-out", "declined", "refused"]),
      receiptId: Schema.optionalKey(Schema.String),
    }),
    errors: [CardDeclined, OutOfStock],
  },
  async (order, step) => {
    const started = await step.run("start", () => ({ at: new Date(), by: undefined, orderId: order.orderId }));
    //=> [step.run] started: { at: string; orderId: string }

    try {
      const reserved = await step.invoke("reserve", reserveStock, { orderId: order.orderId, items: order.items });
      //=> [step.invoke.workflow] reserved: { reservationId: string }
      await step.defer("release", (info) => ({ released: reserved.reservationId, key: info.idempotencyKey }));
    } catch (error) {
      if (error instanceof OutOfStock) {
        const { data } = error;
        //=> [error.child-workflow] data: { readonly sku: string; readonly left: number }
        await step.run("tell-sold-out", () => `${data.sku}: ${data.left} left`);
        return { status: "sold-out" };
      }
      throw error;
    }

    if (order.total > 1000) {
      const approval = await step.waitForEvent("approval", {
        event: orderApproved(order.orderId),
        schema: OrderApproved,
        timeout: "3d",
      });
      //=> [step.wait-for-event] approval: { by: string; note?: string | undefined } | null
      if (approval === null) {
        return { status: "refused" };
      }
    }

    try {
      const charge = await step.invoke("charge", chargeCard, {
        orderId: order.orderId,
        last4: order.last4,
        total: order.total,
      });
      //=> [step.invoke.job] charge: { chargeId: string; total: number }
      await step.run("record", () => charge.chargeId);
    } catch (error) {
      if (error instanceof CardDeclined) {
        const { last4 } = error.data;
        //=> [error.child-job] last4: string
        await step.run("tell-declined", () => last4);
        return { status: "declined" };
      }
      throw error;
    }

    const { label, tax } = await step.all("papers", {
      label: (branch) => branch.run("print", () => ({ pdf: `label_${order.orderId}` })),
      tax: async (branch) => {
        await branch.sleep("cool-off", "1m");
        return branch.run("report", () => 7);
      },
    });
    //=> [step.all.object] label: { pdf: string }
    //=> [step.all.object.async] tax: number
    const weights = await step.all(
      "weights",
      order.items.map((item) => (branch) => branch.run("weigh", () => ({ sku: item.sku, grams: 10 })))
    );
    //=> [step.all.list] weights: { sku: string; grams: number }[]

    const courier = await step.race("courier", {
      bike: (branch) => branch.run("ask", () => ({ minutes: 20 })),
      van: (branch) => branch.run("ask", () => "tomorrow"),
    });
    //=> [step.race] courier: { readonly label: "bike"; readonly value: { minutes: number } } | { readonly label: "van"; readonly value: string }

    const picked = await step.select("picked-up", {
      signed: { event: `order.${order.orderId}.signed`, schema: z.object({ name: z.string() }) },
      receipt: { invoke: sendReceipt, input: { orderId: order.orderId, email: order.email } },
      late: { sleep: "2d" },
    });
    if (picked.label === "signed") {
      const signature = picked.value;
      //=> [step.select.event] signature: { name: string } | null
      await step.run("save-signature", () => signature?.name ?? "nobody");
    } else if (picked.label === "receipt") {
      const receipt = picked.value;
      //=> [step.select.invoke] receipt: { receiptId: string }
      return { status: "shipped", receiptId: receipt.receiptId };
    } else {
      const nothing = picked.value;
      //=> [step.select.sleep] nothing: undefined
      await step.run("log-late", () => nothing ?? null);
    }

    const insured = await step.patched("insurance");
    //=> [step.patched] insured: boolean
    const receipt = await step.run("receipt", () => ({ receiptId: insured ? "rcpt_i" : "rcpt_n", weights, courier }), {
      schema: z.object({ receiptId: z.string() }),
    });
    //=> [step.run.schema] receipt: { receiptId: string }
    if (label.pdf === "" || tax < 0) {
      throw new CourierDown("no label");
    }
    return { status: "shipped", receiptId: `${receipt.receiptId}_${started.orderId}` };
  }
);

export const workflows = [reserveStock, checkout];
