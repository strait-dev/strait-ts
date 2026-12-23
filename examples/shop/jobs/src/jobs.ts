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
      const child = await ctx.spawn(sendReceipt, order, { waitForRun: true });
      ctx.log.info("receipt", { run: child.id });
      sent += 1;
      await ctx.checkpoint({ sent });
    }
    return { day: input.day, sent };
  }
);

export const jobs = [sendReceipt, chargeCard, sendDay];
