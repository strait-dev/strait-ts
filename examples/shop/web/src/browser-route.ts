import { chargeCard, sendReceipt } from "@shop/jobs";
import { createBrowserRoute } from "@strait/ts/browser-route";

import { orderOf, userOf } from "./session.js";

/**
 * The route the hooks call: mount it for GET and POST at `/api/strait/browser`. A browser may send a receipt and charge a card,
 * for an order of its own user, and read those runs. Every other job of the shop is refused.
 */
export const browserRoute = createBrowserRoute({
  allow: [sendReceipt, chargeCard],
  authorize: async (call) => {
    const user = await userOf(call.request);
    const { orderId } = call.input;
    //=> [browser-route.input] orderId: string
    const order = await orderOf(orderId);
    if (user === undefined || order?.userId !== user.id) {
      return false;
    }
    // The input has the type of its job. A browser does not set the price.
    return call.slug === "charge-card"
      ? call.input.total === order.total
      : call.input.email === user.email;
  },
});
