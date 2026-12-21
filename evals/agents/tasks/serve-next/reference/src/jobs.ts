import { defineJob } from "@strait/ts";
import { Schema } from "effect";

export const resizeImage = defineJob(
  { slug: "resize-image", input: Schema.Struct({ url: Schema.String, width: Schema.Number }) },
  async (input) => ({ url: input.url, width: input.width })
);
