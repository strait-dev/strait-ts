/**
 * T5 of the 0.8.0 plan: types do not lie at run time. A value from the network that does not fit its schema never
 * reaches the code as the type: it gives a typed error. The values are generated. A `test.failing` is a known
 * failure: it must be made a plain test once it passes.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";

import { defineJob, defineWorkflow } from "../src/index";
import { testJob, testWorkflow } from "../src/testing/index";

const Receipt = z.object({ receiptId: z.string() });

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Numbers from 0 to 1, the same in every run of the tests. */
const numbers = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

const jsonOf = (next: () => number, depth: number): Json => {
  const leaves: Json[] = [null, next() > 0.5, next() * 100, `s${next()}`];
  const pick = Math.floor(next() * (depth === 0 ? 4 : 6));
  if (pick < 4) {
    return leaves[pick] ?? null;
  }
  const size = Math.floor(next() * 3);
  const items = Array.from({ length: size }, () => jsonOf(next, depth - 1));
  const keys = ["receiptId", "receiptID", "id"];
  return pick === 4
    ? items
    : Object.fromEntries(items.map((item, index) => [keys[index], item]));
};

/** 60 JSON values that are not a receipt, some of them with its field and a wrong type. */
const wrongValues: readonly Json[] = (() => {
  const next = numbers(7);
  const found: Json[] = [];
  while (found.length < 60) {
    const value = jsonOf(next, 2);
    if (!Receipt.safeParse(value).success) {
      found.push(value);
    }
  }
  return found;
})();

const forEach = async (check: (value: Json) => Promise<void>) => {
  await Promise.all(wrongValues.map(check));
};

describe("a wrong value from the network gives a typed error", () => {
  test("the input of a job", () =>
    forEach(async (value) => {
      const job = defineJob({ slug: "a", input: Receipt }, () => "ran");
      const result = await testJob(job, value as never);
      expect(result.status).toBe("failed");
    }));

  test("the input of a workflow", () =>
    forEach(async (value) => {
      const workflow = defineWorkflow(
        { name: "a", input: Receipt },
        async () => "ran"
      );
      const outcome = await testWorkflow(workflow, {
        input: value as never,
      }).drive();
      expect(outcome.error?.type).toBe("strait.invalid_input");
    }));

  const waiting = async (payload: Json) => {
    const workflow = defineWorkflow({ name: "a" }, async (_input, step) => {
      await step.waitForEvent("paid", { event: "paid", schema: Receipt });
      return "ran";
    });
    const run = testWorkflow(workflow, {
      input: undefined,
      retry: { maxAttempts: 1 },
    });
    await run.drive();
    return run.sendEvent("paid", payload);
  };

  test("the payload of an event never reaches the code", () =>
    forEach(async (value) => {
      if (value !== null) {
        expect((await waiting(value)).status).toBe("dead_letter");
      }
    }));

  test("the payload of an event says which field is wrong", async () => {
    const { error } = await waiting({ receiptId: 1 });
    expect(error?.type).toStartWith("strait.");
    expect(error?.message).toContain('step.waitForEvent("paid")');
    expect(error?.message).toContain("receiptId");
  });

  // Phase 2: the schema is not asked, and `null` also means that the wait timed out.
  test.failing("the payload null of an event is not a timeout", async () => {
    expect((await waiting(null)).status).toBe("dead_letter");
  });

  test("the output of a child run", () =>
    forEach(async (value) => {
      const child = defineJob(
        { slug: "child", input: Schema.Struct({}), output: Receipt },
        () => ({ receiptId: "r" })
      );
      const workflow = defineWorkflow({ name: "a" }, async (_input, step) => {
        await step.invoke("child", child, {});
        return "ran";
      });
      // The child of a real run may be of another version; `resolveInvoke` refuses such an output.
      const { status, error } = await testWorkflow(workflow, {
        input: undefined,
        journal: [
          { name: "child", type: "invoke", state: "completed", result: value },
        ],
      }).drive();
      expect(status).toBe("dead_letter");
      expect(error?.type).toBe("strait.invalid_result");
      expect(error?.message).toContain('step.invoke("child")');
    }));
});
