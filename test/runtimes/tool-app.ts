/** An app that defines a tool, for the check that it loads no code of the worker. */
import { Schema } from "effect";
import { defineTool } from "../../src/index";

export const findOrder = defineTool(
  {
    name: "find_order",
    input: Schema.Struct({ orderId: Schema.String }),
    output: Schema.Struct({ status: Schema.Literals(["paid", "open"]) }),
  },
  () => ({ status: "paid" })
);
