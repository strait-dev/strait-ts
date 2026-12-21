import { defineJob } from "@strait/ts";
import { Schema } from "effect";

export const summarize = defineJob(
  { slug: "summarize", name: "Summarize", input: Schema.Struct({ text: Schema.String }) },
  async (input, ctx) => {
    await ctx.heartbeat();
    return { summary: input.text.slice(0, 5) };
  }
);

export const tagPost = defineJob(
  { slug: "tag-post", name: "Tag post", input: Schema.Struct({ postId: Schema.String, tags: Schema.Array(Schema.String) }) },
  async (input) => ({ postId: input.postId, count: input.tags.length })
);
