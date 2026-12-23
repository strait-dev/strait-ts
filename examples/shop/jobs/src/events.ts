import { defineEvent } from "@strait/ts";
import { z } from "zod";

/** A person accepts a large order. The key has the order: `orderApproved({ orderId })` is the event of one. */
export const orderApproved = defineEvent(
  "order.{orderId}.approved",
  z.object({ by: z.string(), note: z.string().optional() })
);

/** The customer signs for an order. */
export const orderSigned = defineEvent("order.{orderId}.signed", z.object({ name: z.string() }));
