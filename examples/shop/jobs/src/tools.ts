import { defineTool } from "@strait/ts/worker";
import { Schema } from "effect";
import { z } from "zod";

/** Finds an order. Its schemas are Zod. */
export const findOrder = defineTool(
  {
    name: "find_order",
    describe: "Finds an order by its id.",
    input: z.object({ orderId: z.string() }),
    output: z.object({ found: z.boolean() }),
  },
  (input) => {
    //=> [tool.input] input: { orderId: string }
    return { found: input.orderId.startsWith("o_") };
  }
);

/** Refunds an order. Its input schema is an Effect Schema: a model sends the amount as text, the code gets a number. */
export const refundOrder = defineTool(
  {
    name: "refund_order",
    describe: "Refunds a part of an order.",
    input: Schema.Struct({ orderId: Schema.String, amount: Schema.NumberFromString }),
    output: Schema.Struct({ refunded: Schema.NumberFromString }),
  },
  async (input, ctx) => {
    //=> [tool.input.effect-schema] input: { readonly orderId: string; readonly amount: number }
    //=> [tool.context] ctx.idempotencyKey: string
    return { refunded: String(input.amount) };
  }
);

export const tools = [findOrder, refundOrder];
