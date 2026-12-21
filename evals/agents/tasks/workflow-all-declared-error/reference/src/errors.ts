import { defineError } from "@strait/ts";
import { Schema } from "effect";

export const CardDeclined = defineError("card_declined", {
  data: Schema.toStandardSchemaV1(Schema.Struct({ last4: Schema.String })),
  retry: false,
});
