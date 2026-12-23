/**
 * The schemas of a workflow (sdk-design section 3): `defineWorkflow({ slug: name, input, output, errors })`. The input is
 * checked at the start of each call, before any step, and the code gets what the schema gives; the output is checked,
 * and encoded by an Effect Schema, before the run completes. Each takes an Effect Schema as it is, or any Standard
 * Schema, as `defineJob` does. No coverage row names these checks yet: the tests are named for what they prove.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import type { StandardSchemaV1 } from "../../src/standard-schema";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import { Counter } from "./counter";
import { Drive } from "./drive";

const Order = Schema.Struct({
  orderId: Schema.String,
  total: Schema.NumberFromString,
});

/** A Standard Schema that counts how many times it checked a value. */
const counted = <A>(
  schema: StandardSchemaV1<unknown, A>,
  counter: Counter
): StandardSchemaV1<unknown, A> => ({
  "~standard": {
    ...schema["~standard"],
    validate: (value) => {
      counter.add("validate");
      return schema["~standard"].validate(value);
    },
  },
});

describe("the input schema", () => {
  test("an input that fits an Effect Schema reaches the code as the schema decodes it, on every call", async () => {
    const drive = new Drive({
      call: { input: { orderId: "ord_1", total: "42" } },
    });
    const seen: unknown[] = [];
    const flow = defineWorkflow(
      { slug: "flow", input: Order },
      async (order, step) => {
        seen.push(order);
        const doubled = await step.run("double", () => order.total * 2);
        await step.sleep("cool-off", "1m");
        return { orderId: order.orderId, doubled };
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    expect(drive.strait.resolveWait("cool-off")).toBe(true);
    const done = await drive.call(flow);
    expect(done).toMatchObject({
      outcome: "completed",
      output: { orderId: "ord_1", doubled: 84 },
    });
    expect(seen).toEqual([
      { orderId: "ord_1", total: 42 },
      { orderId: "ord_1", total: 42 },
    ]);
  });

  test("the input is checked at the start of each call, before any step", async () => {
    const checks = new Counter();
    const drive = new Drive({ call: { input: { orderId: "ord_1" } } });
    const flow = defineWorkflow(
      {
        slug: "flow",
        input: counted(
          Schema.toStandardSchemaV1(Schema.Struct({ orderId: Schema.String })),
          checks
        ),
      },
      async (order, step) => {
        await step.sleep("cool-off", "1m");
        return order.orderId;
      }
    );
    await drive.call(flow);
    expect(checks.get("validate")).toBe(1);
    drive.strait.resolveWait("cool-off");
    expect((await drive.call(flow)).output).toBe("ord_1");
    expect(checks.get("validate")).toBe(2);
  });

  test("an input that does not fit ends the run with strait.invalid_input, which names the field, before any step and never tried again", async () => {
    const drive = new Drive({
      call: { input: { orderId: 7, total: "42" } },
      script: { tries: { charge: 3 } },
    });
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow", input: Order },
      async (order, step) => {
        ran.add("code");
        return await step.run("charge", () => order.total);
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).toMatchObject({
      type: "strait.invalid_input",
      retry: false,
      data: { field: "orderId" },
    });
    expect(outcome.error?.message).toContain(
      'The input of the workflow "flow"'
    );
    expect(outcome.error?.message).toContain("orderId");
    expect(outcome.error?.message).toContain(
      "https://docs.strait.dev/errors/strait.invalid_input"
    );
    expect(outcome.step).toBeUndefined();
    expect(ran.get("code")).toBe(0);
    expect(drive.strait.saves).toEqual([]);
  });

  test("a Standard Schema of another library is checked the same way: Zod", async () => {
    const flow = defineWorkflow(
      { slug: "flow", input: z.object({ orderId: z.string() }) },
      async (order) => order.orderId
    );
    const good = new Drive({ call: { input: { orderId: "ord_1" } } });
    expect(await good.call(flow)).toMatchObject({
      outcome: "completed",
      output: "ord_1",
    });
    const bad = new Drive({ call: { input: {} } });
    expect((await bad.call(flow)).error).toMatchObject({
      type: "strait.invalid_input",
      retry: false,
      data: { field: "orderId" },
    });
  });
});

describe("the output schema", () => {
  test("an output that fits is encoded by an Effect Schema before the run completes", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      {
        slug: "flow",
        output: Schema.Struct({ total: Schema.NumberFromString }),
      },
      async (_input: unknown, step) => ({
        total: await step.run("total", () => 42),
      })
    );
    expect(await drive.call(flow)).toMatchObject({
      outcome: "completed",
      output: { total: "42" },
    });
  });

  test("an output that does not fit ends the run with strait.invalid_output, never tried again, and the steps stay saved", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow", output: Schema.Struct({ total: Schema.Number }) },
      async (_input: unknown, step) => {
        const total = await step.run("total", () => "not a number");
        return { total } as unknown as { total: number };
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).toMatchObject({
      type: "strait.invalid_output",
      retry: false,
      data: { field: "total" },
    });
    expect(outcome.error?.message).toContain(
      'The output of the workflow "flow"'
    );
    expect(drive.strait.journal().map((row) => row.state)).toEqual([
      "completed",
    ]);
  });

  test("a Standard Schema of another library checks the output and gives what it gives", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow", output: z.object({ sent: z.boolean() }) },
      async () => ({ sent: true, extra: "dropped by the schema" })
    );
    expect(await drive.call(flow)).toMatchObject({
      outcome: "completed",
      output: { sent: true },
    });
    expect((await drive.call(flow)).output).not.toHaveProperty("extra");
  });
});

describe("defineWorkflow", () => {
  test("refuses an input or an output that is not a schema, with strait.invalid_step", () => {
    for (const options of [
      { slug: "flow", input: { orderId: "string" } },
      { slug: "flow", output: "a string" },
    ]) {
      let thrown: unknown;
      try {
        defineWorkflow(options as never, async () => null);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(WorkflowError);
      expect((thrown as WorkflowError).type).toBe("strait.invalid_step");
      expect((thrown as WorkflowError).message).toContain(
        "give an Effect Schema or a Standard Schema"
      );
    }
  });

  test("keeps its schemas on the workflow it gives", () => {
    const output = Schema.Struct({ sent: Schema.Boolean });
    const flow = defineWorkflow(
      { slug: "flow", input: Order, output },
      async () => ({ sent: true })
    );
    expect(flow.input).toBe(Order);
    expect(flow.output).toBe(output);
    const bare = defineWorkflow({ slug: "bare" }, async () => null);
    expect(bare).not.toHaveProperty("input");
    expect(bare).not.toHaveProperty("output");
  });
});
