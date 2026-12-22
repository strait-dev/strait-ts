import { z } from "zod";

/** The event a person sends to accept a large order. */
export const OrderApproved = z.object({ by: z.string(), note: z.string().optional() });

/** The key of the approval of one order. */
export const orderApproved = (orderId: string) => `order.${orderId}.approved`;
