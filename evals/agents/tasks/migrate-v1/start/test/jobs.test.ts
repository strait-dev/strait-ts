import { expect, test } from "bun:test";
import { summarize, tagPost } from "../src/jobs";

test("the jobs keep their slugs", () => {
  expect(summarize.slug).toBe("summarize");
  expect(tagPost.slug).toBe("tag-post");
});
