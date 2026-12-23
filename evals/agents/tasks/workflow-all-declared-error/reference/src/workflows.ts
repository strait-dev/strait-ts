import { defineWorkflow } from "@strait/ts";
import { CardDeclined } from "./errors";

export const chargeCard = defineWorkflow(
  { slug: "charge-card", errors: [CardDeclined] },
  async (input: { orderId: string; last4: string }) => {
    if (input.last4 === "0000") {
      throw new CardDeclined({ last4: input.last4 });
    }
    return { chargeId: `ch_${input.orderId}` };
  }
);

export const reserveStock = defineWorkflow({ slug: "reserve-stock" }, async (_input: { orderId: string }) => ({
  reserved: true,
}));

export const checkout = defineWorkflow(
  { slug: "checkout", errors: [CardDeclined] },
  async (input: { orderId: string; last4: string }, step) => {
    try {
      const { charge } = await step.all("charge-and-reserve", {
        charge: (s) => s.invoke("charge", chargeCard, { orderId: input.orderId, last4: input.last4 }),
        stock: (s) => s.invoke("reserve", reserveStock, { orderId: input.orderId }),
      });
      return { status: "paid", chargeId: charge.chargeId };
    } catch (error) {
      if (error instanceof CardDeclined) {
        return { status: "declined", last4: input.last4 };
      }
      throw error;
    }
  }
);
