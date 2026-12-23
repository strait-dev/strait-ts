import type { RetryPolicy } from "@strait/ts";
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";
import { CardDeclined, chargeCard, sendReceipt } from "./jobs";

const patient: RetryPolicy = {
  maxAttempts: 5,
  initialDelay: "2s",
  maxDelay: "5m",
  retryOn: ["crash", "job_error"],
};

export const approved = defineEvent(
  "order.{orderId}.approved",
  z.object({ by: z.string() })
);
const delivered = defineEvent("order.{orderId}.delivered", z.unknown());

export const checkout = defineWorkflow(
  {
    slug: "checkout",
    input: z.object({
      orderId: z.string(),
      email: z.string(),
      last4: z.string(),
      cents: z.number(),
    }),
    errors: [CardDeclined],
    runTimeout: "7d",
    budget: "10s",
    retry: { maxAttempts: 4, initialDelay: "5s" },
  },
  async ({ orderId, email, last4, cents }, step) => {
    const stock = await step.run("reserve", () => ({ reserved: orderId }), {
      retry: patient,
    });
    if (cents > 100_000) {
      const approval = await step.waitForEvent(
        "approval",
        approved({ orderId }),
        { timeout: "3d" }
      );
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

/** Waits for the parcel, then thanks the customer. */
export const thankCustomer = defineWorkflow(
  {
    slug: "thank-customer-after-delivery",
    input: z.object({ orderId: z.string(), email: z.string() }),
  },
  async ({ orderId, email }, step) => {
    await step.waitForEvent("delivered", delivered({ orderId }), {
      timeout: "7d",
    });
    await step.invoke("receipt", sendReceipt, { orderId, email });
    return { thanked: true };
  }
);
