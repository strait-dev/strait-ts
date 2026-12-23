import type { StepRetryPolicy } from "strait-ts-0.7.2";
import { defineWorkflow } from "strait-ts-0.7.2";
import { z } from "zod";
import { CardDeclined, chargeCard, sendReceipt } from "./jobs";

const patient: StepRetryPolicy = {
  max_attempts: 5,
  initial_delay_secs: 2,
  max_delay_secs: 300,
  retry_on: ["crash", "job_error"],
};

export const checkout = defineWorkflow(
  {
    name: "checkout",
    input: z.object({
      orderId: z.string(),
      email: z.string(),
      last4: z.string(),
      cents: z.number(),
    }),
    errors: [CardDeclined],
  },
  async ({ orderId, email, last4, cents }, step) => {
    const stock = await step.run("reserve", () => ({ reserved: orderId }), {
      retry: patient,
    });
    if (cents > 100_000) {
      const approval = await step.waitForEvent("approval", {
        event: `order.${orderId}.approved`,
        schema: z.object({ by: z.string() }),
        timeout: "3d",
      });
      if (approval === null) {
        return { status: "expired" };
      }
    }
    try {
      const charge = await step.invoke("charge", chargeCard, {
        orderId,
        last4,
        cents,
      });
      await step.all("after", {
        receipt: (s) => s.invoke("receipt", sendReceipt, { orderId, email }),
        stats: (s) => s.run("stats", () => ({ counted: stock.reserved })),
      });
      return { status: "paid", chargeId: charge.chargeId };
    } catch (error) {
      if (error instanceof CardDeclined) {
        return { status: "declined", last4: error.data.last4 };
      }
      throw error;
    }
  }
);
