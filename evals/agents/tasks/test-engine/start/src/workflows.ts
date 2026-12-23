import { defineError, defineEvent, defineWorkflow } from "@strait/ts";
import { Schema } from "effect";

export const PaymentFailed = defineError("payment_failed", { retry: true });

export const subscriptionCancelled = defineEvent(
  "subscription.{subscriptionId}.cancelled",
  Schema.Struct({ reason: Schema.String })
);

/** Charges a subscription, retrying a failed payment; the customer can cancel while a retry waits. */
export const renewSubscription = defineWorkflow(
  { slug: "renew-subscription", errors: [PaymentFailed] },
  async (input: { subscriptionId: string; cardOk: boolean }, step) => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const paid = await step.run(`charge-${attempt}`, () => {
        if (!input.cardOk) {
          return { ok: false as const };
        }
        return { ok: true as const };
      });
      if (paid.ok) {
        return { status: "renewed" };
      }
      if (attempt < 3) {
        const cancelled = await step.waitForEvent(
          `wait-${attempt}`,
          subscriptionCancelled({ subscriptionId: input.subscriptionId }),
          { timeout: "1d" }
        );
        if (cancelled !== null) {
          return { status: "cancelled_by_user" };
        }
      }
    }
    await step.run("cancel", () => ({ cancelled: input.subscriptionId }));
    return { status: "cancelled" };
  }
);
