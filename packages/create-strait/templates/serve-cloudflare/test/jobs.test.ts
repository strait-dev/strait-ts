import assert from "node:assert/strict";
import { test } from "node:test";
import { testJob } from "@strait/ts/testing";

import { summarize } from "../src/jobs.ts";

test("a summary has at most 80 characters", async () => {
  const result = await testJob(summarize, { text: "a".repeat(200) });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { summary: "a".repeat(80) });
});
