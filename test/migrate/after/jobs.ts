import type { RunContext } from "@strait/ts";
import { defineError, defineJob } from "@strait/ts";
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
    input: Receipt,
    output: z.object({ sentTo: z.string() }),
  },
  async (input, ctx) => {
    ctx.log.info("sending", { orderId: input.orderId });
    await ctx.progress(50, "rendered", { eta: "2s" });
    await ctx.saveOutput("receipt", { orderId: input.orderId });
    return { sentTo: input.email };
  }
);

const remember = async (ctx: RunContext, orderId: string) => {
  await ctx.memory.set(`charged-${orderId}`, true, { ttl: "1d" });
};

export const chargeCard = defineJob(
  {
    slug: "charge-card",
    input: z.object({
      orderId: z.string(),
      last4: z.string(),
      cents: z.number(),
    }),
    errors: [CardDeclined],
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
      await ctx.continueAsNew({ page: page + 1 });
    }
    return { page };
  }
);
