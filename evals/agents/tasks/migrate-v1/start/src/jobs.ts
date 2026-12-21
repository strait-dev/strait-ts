import { defineJob, zodSchema } from "@strait/ts";

export const summarize = defineJob({
  name: "Summarize",
  slug: "summarize",
  projectId: "proj_123",
  executionMode: "http",
  schema: zodSchema({
    parse: (input) => input as { text: string },
    toJSON: () => ({ type: "object" }),
  }),
  run: async (payload, ctx) => {
    await ctx.heartbeat();
    return { summary: payload.text.slice(0, 5) };
  },
});

export const tagPost = defineJob({
  name: "Tag post",
  slug: "tag-post",
  projectId: "proj_123",
  executionMode: "http",
  schema: zodSchema({
    parse: (input) => input as { postId: string; tags: string[] },
    toJSON: () => ({ type: "object" }),
  }),
  run: async (payload) => ({ postId: payload.postId, count: payload.tags.length }),
});
