import { expect, test } from "bun:test";
import { testJob } from "@strait/ts/testing";

import { summarize } from "../src/jobs.ts";

test("a summary has at most 80 characters", async () => {
  const result = await testJob(summarize, { text: "a".repeat(200) });
  expect(result).toMatchObject({
    status: "completed",
    output: { summary: "a".repeat(80) },
  });
});
