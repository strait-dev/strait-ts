import { defineError } from "@strait/ts";
import { Schema } from "effect";
import { z } from "zod";

/** The bank refused the card. Another try does not help. */
export const CardDeclined = defineError("card_declined", {
  data: z.object({ last4: z.string() }),
  retry: false,
});

/** A product of the order is sold out. */
export const OutOfStock = defineError("out_of_stock", {
  data: Schema.Struct({ sku: Schema.String, left: Schema.Number }),
});

/** The courier did not answer. It has no data. */
export const CourierDown = defineError("courier_down");
