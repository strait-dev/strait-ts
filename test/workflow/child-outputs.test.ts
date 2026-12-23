/**
 * What a parent gets for the output of a child: checked with the output schema of the child, and what the types of
 * `step.invoke` say. The step that waited is named when it does not fit.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import { defineJob } from "../../src/index";
import { testWorkflow } from "../../src/testing";
import type { InvokeTarget } from "../../src/workflow";
import { defineWorkflow, WorkflowError } from "../../src/workflow";

const Sized = Schema.Struct({
  size: Schema.NumberFromString,
  at: Schema.DateFromString,
});
const AT = "2026-01-02T00:00:00.000Z";
const input = Schema.Struct({});

/** What the parent gets for a child that ended with this JSON, or the error it catches. */
const seenBy = async (child: InvokeTarget, result: unknown) => {
  let seen: unknown;
  const parent = defineWorkflow({ slug: "parent" }, async (_: null, step) => {
    seen = await step
      .invoke("child", child as never, {} as never)
      .catch((error: unknown) => error);
  });
  await testWorkflow(parent, {
    input: null,
    journal: [{ name: "child", type: "invoke", state: "completed", result }],
  }).drive();
  return seen;
};

const job = (output: unknown) =>
  defineJob(
    { slug: "sizes", input, output: output as never },
    () => undefined as never
  );
const workflow = (output: unknown) =>
  defineWorkflow(
    { slug: "sizes", output: output as never },
    () => undefined as never
  );

describe("the output of a child", () => {
  test("a job with an Effect Schema: the decoded value, without fields the schema does not name", async () => {
    expect(
      await seenBy(job(Sized), { size: "3", at: AT, extra: true })
    ).toEqual({ size: 3, at: new Date(AT) });
  });

  test("a workflow: the decoded value too", async () => {
    const wire = { size: "3", at: AT };
    expect(await seenBy(workflow(Sized), wire)).toEqual({
      size: 3,
      at: new Date(AT),
    });
  });

  test("another schema: checked, and what it gives", async () => {
    const output = z.object({ size: z.number().default(1) });
    expect(await seenBy(job(output), { extra: 1 })).toEqual({ size: 1 });
  });

  test("no schema: given as it came", async () => {
    expect(await seenBy(job(undefined), { any: "thing" })).toEqual({
      any: "thing",
    });
  });

  for (const output of [Schema.Void, Schema.Undefined, z.void()]) {
    test("a child that gave nothing comes back as null, which a schema of nothing takes", async () => {
      expect((await seenBy(job(output), null)) ?? null).toBeNull();
    });
  }

  for (const [kind, child] of [
    ["job", job(Sized)],
    ["workflow", workflow(Sized)],
    ["Zod job", job(z.object({ size: z.string() }))],
  ] as const) {
    test(`one that a ${kind} could not give is a typed error that names the step and the field`, async () => {
      const seen = (await seenBy(child, { size: 3, at: AT })) as WorkflowError;
      expect(seen).toBeInstanceOf(WorkflowError);
      expect(seen).toMatchObject({
        type: "strait.invalid_result",
        retry: false,
      });
      expect(seen.message).toContain('step.invoke("child")');
      expect(seen.message).toContain('"sizes"');
      expect(seen.message).toContain("size");
      expect(seen.step).toHaveLength(32);
    });
  }
});

describe("in a select", () => {
  const child = job(Sized);
  const parent = defineWorkflow({ slug: "parent" }, (_: null, step) =>
    step.select("first", {
      child: { invoke: child, input: {} as never },
      paid: { event: "paid", schema: z.object({ amount: z.number() }) },
    })
  );
  const start = async () => {
    const run = testWorkflow(parent, { input: null });
    await run.drive();
    return run;
  };

  test("the output of the child is checked and decoded", async () => {
    const run = await start();
    expect(
      await run
        .resolveInvoke("first", child, {
          label: "child",
          output: { size: 3 } as never,
        })
        .catch((error: unknown) => error)
    ).toMatchObject({ code: "strait.test_invalid_output" });
    expect(
      await run.resolveInvoke("first", child, {
        label: "child",
        output: { size: "3", at: AT } as never,
      })
    ).toMatchObject({
      status: "completed",
      output: { label: "child", value: { size: 3 } },
    });
  });

  test("a wrong payload is a typed error that names the wait", async () => {
    const { error } = await (await start()).sendEvent(
      { event: "paid" },
      { amount: "1" }
    );
    expect(error?.type).toBe("strait.invalid_result");
    expect(error?.message).toContain('the wait "paid" of step.select("first")');
    expect(error?.message).toContain("amount");
  });
});

describe("code_changed", () => {
  test("names at most three steps of each side, with their branches and numbers, inside the limit of a message", async () => {
    const name = "n".repeat(255);
    const { reason, error } = await testWorkflow(
      defineWorkflow({ slug: "flow" }, (_: null, step) =>
        step.all(
          name,
          Array.from({ length: 5 }, () => (branch) => branch.run(name, () => 1))
        )
      ),
      {
        input: null,
        journal: Array.from({ length: 5 }, (_, counter) => ({
          name: `old ${name}`.slice(0, 255),
          counter,
          type: "sleep",
          state: "completed" as const,
        })),
      }
    ).drive();
    expect(reason).toBe("code_changed");
    const message = error?.message ?? "";
    expect(message).toContain("(number 3 of that name) and 2 more");
    expect(message).toContain("in the branch");
    expect(message).toContain("step.patched");
    // The limit is of the message of the client; the engine adds what Strait says before it.
    expect([...message].length).toBeLessThanOrEqual(1024);
  });
});
