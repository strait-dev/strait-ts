import { defineJob } from "@strait/ts";
import { Schema } from "effect";
import { z } from "zod";

import { CardDeclined } from "./errors.js";

/** Sends the receipt of an order. Its schemas are Zod. */
export const sendReceipt = defineJob(
  {
    slug: "send-receipt",
    input: z.object({ orderId: z.string(), email: z.string() }),
    output: z.object({ receiptId: z.string() }),
  },
  async (input, ctx) => {
    //=> [job.input] input: { orderId: string; email: string }
    ctx.log.info("sending the receipt", { orderId: input.orderId });
    return { receiptId: `rcpt_${input.orderId}` };
  }
);

/** Charges a card. Its schemas are Effect Schemas, passed as they are. */
export const chargeCard = defineJob(
  {
    slug: "charge-card",
    input: Schema.Struct({ orderId: Schema.String, last4: Schema.String, total: Schema.Finite }),
    output: Schema.Struct({ chargeId: Schema.String, total: Schema.Finite }),
    errors: [CardDeclined],
  },
  async (input) => {
    //=> [job.input.effect-schema] input: { readonly orderId: string; readonly last4: string; readonly total: number }
    if (input.last4 === "0000") {
      throw new CardDeclined({ last4: input.last4 });
    }
    return { chargeId: `ch_${input.orderId}`, total: input.total };
  }
);

/** Sends the receipts of a day: one child run for each order, with a checkpoint to go on from. */
export const sendDay = defineJob(
  {
    slug: "send-day",
    input: z.object({ day: z.string(), orders: z.array(z.object({ orderId: z.string(), email: z.string() })) }),
  },
  async (input, ctx) => {
    let sent = 0;
    for (const order of input.orders) {
      const child = await ctx.spawn(sendReceipt, order);
      ctx.log.info("receipt", { run: child.id });
      sent += 1;
      await ctx.checkpoint({ sent });
    }
    return { day: input.day, sent };
  }
);

/** Counts the stock again. The orders of ten seconds are one run, and one run a night counts everything. */
export const countStock = defineJob(
  {
    slug: "count-stock",
    input: z.object({ product: z.string(), full: z.boolean().default(false) }),
    retry: { maxAttempts: 5, initialDelay: "2s" },
    attemptTimeout: "5m",
    concurrency: { total: 1 },
    batch: { window: "10s", maxSize: 100 },
    schedules: { nightly: { cron: "0 3 * * *", timezone: "Europe/Lisbon", input: { product: "all", full: true } } },
  },
  async (inputs) => {
    //=> [job.batch.input] inputs: readonly { product: string; full: boolean }[]
    const products = inputs.map((input) => input.product);
    return { products };
  }
);

export const jobs = [sendReceipt, chargeCard, sendDay, countStock];
