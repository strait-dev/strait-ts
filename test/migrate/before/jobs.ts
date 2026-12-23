import type { RunContext } from "strait-ts-0.7.2";
import { defineError, defineJob, zodSchema } from "strait-ts-0.7.2";
import { z } from "zod";

export const CardDeclined = defineError("card_declined", {
  data: z.object({ last4: z.string() }),
  retry: false,
});

const Receipt = z.object({ orderId: z.string(), email: z.string() });

export const sendReceipt = defineJob(
  {
    slug: "send-receipt",
    name: "Send a receipt",
    input: zodSchema(Receipt),
    output: z.object({ sentTo: z.string() }),
  },
  async (input, ctx) => {
    ctx.log.info("sending", { orderId: input.orderId });
    await ctx.progress(50, "rendered", { etaSecs: 2 });
    await ctx.output("receipt", { orderId: input.orderId });
    return { sentTo: input.email };
  }
);

const remember = async (ctx: RunContext, orderId: string) => {
  await ctx.memory.set(`charged-${orderId}`, true, { ttlSecs: 86_400 });
};

export const chargeCard = defineJob(
  {
    slug: "charge-card",
    input: z.object({
      orderId: z.string(),
      last4: z.string(),
      cents: z.number(),
    }),
  },
  async (input, ctx) => {
    if (input.last4 === "0000") {
      throw new CardDeclined({ last4: input.last4 });
    }
    await remember(ctx, input.orderId);
    return { chargeId: `ch_${input.orderId}` };
  }
);

/** Imports the orders of a shop, one page for each run. */
export const importOrders = defineJob(
  { slug: "import-orders", input: z.object({ page: z.number() }) },
  async ({ page }, ctx) => {
    if (page < 3) {
      await ctx.continue({ page: page + 1 });
    }
    return { page };
  }
);

/** Waits for the parcel, then thanks the customer. */
export const thankCustomer = defineJob(
  {
    slug: "thank-customer",
    input: z.object({ orderId: z.string(), email: z.string() }),
  },
  async ({ orderId, email }, ctx) => {
    await ctx.waitForEvent(`order.${orderId}.delivered`, {
      timeoutSecs: 604_800,
    });
    await ctx.spawn(
      "send-receipt",
      { orderId, email },
      { awaitCompletion: true }
    );
    return { thanked: true };
  }
);
