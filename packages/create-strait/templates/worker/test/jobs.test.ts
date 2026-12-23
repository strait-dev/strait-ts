import assert from "node:assert/strict";
import { test } from "node:test";
import { testJob, testWorker } from "@strait/ts/testing";

import { summarize } from "../src/jobs.ts";

test("a summary has at most 80 characters", async () => {
  const result = await testJob(summarize, { text: "a".repeat(200) });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { summary: "a".repeat(80) });
});

// The real worker, connected to a gateway in memory: no key and no network.
test("a worker runs the job", async () => {
  const worker = await testWorker({ jobs: [summarize] });
  const result = await worker.run(summarize, { text: "hello" });
  await worker.drain();
  assert.equal(result.status, "completed");
  assert.deepEqual(result.output, { summary: "hello" });
});
