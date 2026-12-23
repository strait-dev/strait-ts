/**
 * Bugs of workflows and of the test engine that were in `test/known-failures.json` and are fixed.
 */
import { describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { Schema } from "effect";
import { testWorkflow } from "../../src/testing";
import { defineWorkflow } from "../../src/workflow";

const NOW = "2026-01-01T00:00:00.000Z";

/** Drives a workflow that starts a step and does not wait for it. */
const withLostStep = async (code: () => unknown) => {
  const flow = defineWorkflow({ slug: "lost" }, async (_: number, step) => {
    await step.run("first", () => 1);
    // The mistake: no await.
    step.run("charge", code);
    await sleep(20);
    return "done";
  });
  const run = testWorkflow(flow, { input: 1, now: NOW });
  await run.drive();
  // A failed try waits for the next one, which the code does not know.
  return { ...(await run.advance("1h")), journal: run.journal() };
};

describe("a run that ends with a step nobody awaited", () => {
  // Strait ends a run with an error of its own types `dead_letter`; `failed` is for a declared error.
  const ended = {
    status: "dead_letter",
    error: { type: "strait.step_not_awaited", retry: false },
  };

  test("[workflow-lost-step] fails and names the step when the step failed", async () => {
    const seen = await withLostStep(() => {
      throw new Error("card refused");
    });
    expect(seen).toMatchObject(ended);
    expect(seen.error?.message).toContain("charge");
    expect(seen.journal.at(-1)).toMatchObject({
      name: "charge",
      state: "failed",
      error: { message: "card refused" },
    });
  });

  test("[workflow-lost-step-ok] fails and names the step also when the step worked", async () => {
    const seen = await withLostStep(() => "paid");
    expect(seen).toMatchObject(ended);
    expect(seen.error?.message).toContain("charge");
    expect(seen.journal.at(-1)).toMatchObject({
      name: "charge",
      state: "completed",
    });
  });
});

test("[workflow-code-changed-names] code_changed names the steps of the journal the code did not meet, and the new ones", async () => {
  let name = "charge-card";
  const flow = defineWorkflow({ slug: "renamed" }, async (_: number, step) => {
    await step.run(name, () => 1);
    await step.sleep("nap", "1h");
    return "done";
  });
  const run = testWorkflow(flow, { input: 1, now: NOW });
  await run.drive();
  name = "take-payment";
  const seen = await run.advance("2h");
  expect(seen.reason).toBe("code_changed");
  expect(seen.error?.message).toContain(
    'Saved steps it did not meet: run "charge-card", sleep "nap". New steps it met in their place: run "take-payment".'
  );
  expect(seen.error?.message).toContain("step.patched");
});

test("[testing-invoke-output] resolveInvoke refuses an output the schema of the child refuses", async () => {
  const child = defineWorkflow(
    {
      slug: "receipt",
      input: Schema.String,
      output: Schema.Struct({ sent: Schema.Boolean }),
    },
    () => Promise.resolve({ sent: true })
  );
  const parent = defineWorkflow({ slug: "order" }, (_: number, step) =>
    step.invoke("send", child, "ada")
  );
  const run = testWorkflow(parent, { input: 1, now: NOW });
  await run.drive();
  const refused = await run
    .resolveInvoke("send", child, {
      // @ts-expect-error: the output of the child is a boolean
      output: { sent: "not a boolean" },
    })
    .catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "strait.test_invalid_output" });
  expect(String(refused)).toContain("sent");
  // The wait is still open, so the test can go on.
  expect(
    await run.resolveInvoke("send", child, { output: { sent: true } })
  ).toMatchObject({ status: "completed", output: { sent: true } });
});
