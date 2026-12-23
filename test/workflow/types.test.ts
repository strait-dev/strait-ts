import { describe, expect, expectTypeOf, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import type { InputOf, OutputOf } from "../../src/definition/carried";
import { defineJob } from "../../src/job/define";
import type {
  Jsonified,
  RaceResult,
  StandardSchema,
  WorkflowDefinition,
  WorkflowError,
} from "../../src/workflow/index";
import { defineError, defineWorkflow } from "../../src/workflow/index";

const positive: StandardSchema<unknown, number> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "number" && value > 0
        ? { value }
        : { issues: [{ message: "a positive number" }] },
  },
};

describe("workflow types", () => {
  test("a step result has the type JSON gives it", () => {
    expectTypeOf<Jsonified<Date>>().toEqualTypeOf<string>();
    expectTypeOf<Jsonified<{ at: Date; note?: string }>>().toEqualTypeOf<{
      at: string;
      note?: string;
    }>();
    expectTypeOf<
      Jsonified<{ kept: number; maybe: string | undefined; fn: () => void }>
    >().toEqualTypeOf<{ kept: number; maybe?: string }>();
    expectTypeOf<Jsonified<Array<number | undefined>>>().toEqualTypeOf<
      Array<number | null>
    >();
    expectTypeOf<Jsonified<{ toJSON: () => { v: 1 } }>>().toEqualTypeOf<{
      v: 1;
    }>();
    type Fastest = RaceResult<{ eu: () => number; us: () => Date }>;
    expectTypeOf<Fastest["label"]>().toEqualTypeOf<"eu" | "us">();
    expectTypeOf<Fastest["value"]>().toEqualTypeOf<number | string>();
  });

  test("defineWorkflow carries the input and output types", () => {
    const flow = defineWorkflow(
      { slug: "typed" },
      async (input: { id: string }, step) => {
        const at = await step.run("at", () => new Date());
        expectTypeOf(at).toEqualTypeOf<string>();
        const checked = await step.run("checked", () => 2, {
          schema: positive,
        });
        expectTypeOf(checked).toEqualTypeOf<number>();
        const fastest = await step.race("fastest", {
          eu: (branch) => branch.run("call", () => 1),
          us: (branch) => branch.run("call", () => "two"),
        });
        expectTypeOf(fastest.label).toEqualTypeOf<"eu" | "us">();
        expectTypeOf(fastest.value).toEqualTypeOf<number | string>();
        const byIndex = await step.race("by-index", [
          (branch) => branch.run("call", () => true),
        ]);
        expectTypeOf(byIndex.label).toEqualTypeOf<`${number}`>();
        return { id: input.id, at };
      }
    );
    expectTypeOf(flow).toEqualTypeOf<
      WorkflowDefinition<"typed", { id: string }, { id: string; at: string }>
    >();
    expect(flow.slug).toBe("typed");
  });

  test("misuse of the step API does not compile", () => {
    const flow = defineWorkflow({ slug: "misuse" }, async (_input, step) => {
      // @ts-expect-error a duration is milliseconds or a number and ms, s, m, h or d
      await step.sleep("nap", "1y");
      // @ts-expect-error a run needs its function
      await step.run("missing");
      // @ts-expect-error a saved Date comes back as a string
      const at: Date = await step.run("at", () => new Date());
      // @ts-expect-error a branch is a function of its step
      await step.race("race", { eu: 1 });
      // @ts-expect-error the schema decides the output type
      const text: string = await step.run("n", () => 1, { schema: positive });
      return [at, text];
    });
    expect(() =>
      // @ts-expect-error a workflow needs a slug
      defineWorkflow({}, () => 1)
    ).toThrow("is not valid");
    expect(flow.slug).toBe("misuse");
  });

  test("the steps that wait, group and mark carry their types", () => {
    const tracking: StandardSchema<unknown, { tracking: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => ({ value: value as { tracking: string } }),
      },
    };
    const sendEmail = defineJob(
      { slug: "send-email", input: z.object({ to: z.string() }) },
      (input) => ({ sent: input.to.length > 0 })
    );
    const child = defineWorkflow({ slug: "child" }, (input: { n: number }) => ({
      at: new Date(),
      n: input.n,
    }));
    const flow = defineWorkflow({ slug: "waits" }, async (_input, step) => {
      const shipped = await step.waitForEvent("shipped", {
        event: "order.shipped",
        schema: tracking,
      });
      expectTypeOf(shipped).toEqualTypeOf<{ tracking: string } | null>();
      const any = await step.waitForEvent("any", { event: "any" });
      expectTypeOf(any).toEqualTypeOf<unknown>();
      const email = await step.invoke("email", sendEmail, { to: "a" });
      expectTypeOf(email).toEqualTypeOf<{ sent: boolean }>();
      const doubled = await step.invoke("child", child, { n: 1 });
      expectTypeOf(doubled).toEqualTypeOf<{ at: string; n: number }>();
      const both = await step.all("both", {
        a: (branch) => branch.run("a", () => 1),
        b: (branch) => branch.run("b", () => new Date()),
      });
      expectTypeOf(both).toEqualTypeOf<{ a: number; b: string }>();
      const listed = await step.all("listed", [
        (branch) => branch.run("a", () => 1),
        (branch) => branch.run("b", () => "two"),
      ]);
      expectTypeOf(listed[0]).toEqualTypeOf<number>();
      expectTypeOf(listed[1]).toEqualTypeOf<string>();
      const picked = await step.select("pick", {
        shipped: { event: "order.shipped", schema: tracking },
        late: { sleep: "1d" },
      });
      if (picked.label === "shipped") {
        expectTypeOf(picked.value).toEqualTypeOf<{
          tracking: string;
        } | null>();
      } else {
        expectTypeOf(picked.value).toEqualTypeOf<undefined>();
      }
      expectTypeOf(await step.patched("new-tax")).toEqualTypeOf<boolean>();
      expectTypeOf(
        await step.defer("undo", () => undefined)
      ).toEqualTypeOf<void>();
      return 1;
    });
    expect(flow.slug).toBe("waits");
  });

  test("a declared error has its type as its tag and typed data", () => {
    const declineData: StandardSchema<unknown, { code: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => ({ value: value as { code: string } }),
      },
    };
    const CardDeclined = defineError("card_declined", { data: declineData });
    const Timeout = defineError("timeout");
    const declined = new CardDeclined({ code: "fraud" });
    expectTypeOf(declined._tag).toEqualTypeOf<"card_declined">();
    expectTypeOf(declined.type).toEqualTypeOf<"card_declined">();
    expectTypeOf(declined.data).toEqualTypeOf<{ code: string }>();
    expectTypeOf(declined).toMatchTypeOf<WorkflowError>();
    expectTypeOf(new Timeout().data).toEqualTypeOf<undefined>();
    const flow = defineWorkflow(
      { slug: "charge", errors: [CardDeclined, Timeout] },
      (_input: unknown) => 1
    );
    expectTypeOf(flow.errors).toEqualTypeOf<
      readonly [typeof CardDeclined, typeof Timeout]
    >();
  });

  test("misuse of the waits, groups and declared errors does not compile", () => {
    const sendEmail = defineJob(
      { slug: "send-email", input: z.object({ to: z.string() }) },
      (input) => input.to
    );
    const child = defineWorkflow(
      { slug: "child" },
      (input: { n: number }) => input.n
    );
    const CardDeclined = defineError("card_declined", {
      data: positive,
    });
    const flow = defineWorkflow({ slug: "misuse" }, async (_input, step) => {
      // @ts-expect-error the input of a job is its type
      await step.invoke("email", sendEmail, { to: 1 });
      // @ts-expect-error the input of a child workflow is its type
      await step.invoke("child", child, { m: 1 });
      // @ts-expect-error a target is a workflow or a job with a slug
      await step.invoke("nothing", { run: () => 1 }, {});
      // @ts-expect-error a wait for an event needs its key
      await step.waitForEvent("shipped", { timeout: "1h" });
      // @ts-expect-error a branch of an all is a function of its step
      await step.all("all", { a: 1 });
      // @ts-expect-error a wait of a select is a sleep, a time, an event or an invoke
      await step.select("pick", { never: { forever: true } });
      // @ts-expect-error a time is a Date or a string
      await step.sleepUntil("until", 1);
      // @ts-expect-error a cleanup is a function
      await step.defer("undo", "later");
      return 1;
    });
    // @ts-expect-error the data of a declared error with a schema is required
    const missing = new CardDeclined();
    // @ts-expect-error the data of a declared error is the type of its schema
    const wrong = new CardDeclined("fraud");
    expect([flow.slug, missing.type, wrong.type]).toEqual([
      "misuse",
      "card_declined",
      "card_declined",
    ]);
  });

  test("the schemas of a workflow and of its steps give their types: an Effect Schema as it is, or a Standard Schema", () => {
    const Order = Schema.Struct({
      orderId: Schema.String,
      total: Schema.NumberFromString,
    });
    const Amount = Schema.Struct({ amount: Schema.Number });
    const Declined = defineError("card_declined", {
      data: Schema.Struct({ code: Schema.String }),
    });
    const charge = defineWorkflow(
      { slug: "charge", input: Order, output: Amount, errors: [Declined] },
      async (order, step) => {
        expectTypeOf(order).toEqualTypeOf<{
          readonly orderId: string;
          readonly total: number;
        }>();
        const fee = await step.run("fee", () => ({ amount: 1 }), {
          schema: Amount,
        });
        expectTypeOf(fee).toEqualTypeOf<{ readonly amount: number }>();
        const paid = await step.waitForEvent("paid", {
          event: "order.paid",
          schema: Amount,
        });
        expectTypeOf(paid).toEqualTypeOf<{ readonly amount: number } | null>();
        const picked = await step.select("pick", {
          paid: { event: "order.paid", schema: Amount },
          late: { sleep: "1d" },
        });
        if (picked.label === "paid") {
          expectTypeOf(picked.value).toEqualTypeOf<{
            readonly amount: number;
          } | null>();
        }
        return { amount: order.total + fee.amount };
      }
    );
    // A caller sends and gets the encoded side: the total is a string on the wire and a number in the code.
    expectTypeOf<InputOf<typeof charge>>().toEqualTypeOf<{
      readonly orderId: string;
      readonly total: string;
    }>();
    expectTypeOf<OutputOf<typeof charge>>().toEqualTypeOf<{
      readonly amount: number;
    }>();
    expectTypeOf(new Declined({ code: "fraud" }).data).toEqualTypeOf<{
      readonly code: string;
    }>();
    const zodFlow = defineWorkflow(
      { slug: "zod", input: z.object({ id: z.string() }) },
      async (input) => input.id
    );
    expectTypeOf<InputOf<typeof zodFlow>>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<OutputOf<typeof zodFlow>>().toEqualTypeOf<string>();
  });

  test("misuse of the schemas of a workflow does not compile", () => {
    const Order = Schema.Struct({ orderId: Schema.String });
    const Total = Schema.Struct({ total: Schema.Number });
    const Declined = defineError("card_declined", {
      data: Schema.Struct({ code: Schema.String }),
    });
    const wrongOutput = defineWorkflow(
      { slug: "wrong-output", output: Total },
      // @ts-expect-error the code returns the type of the output schema
      async () => ({ total: "1" })
    );
    const wrongInput = defineWorkflow(
      // @ts-expect-error the input of the code is the type of the input schema
      { slug: "wrong-input", input: Order },
      async (input: { orderId: number }) => input.orderId
    );
    const notSchema = () =>
      defineWorkflow(
        // @ts-expect-error a schema is an Effect Schema or a Standard Schema
        { slug: "not-a-schema", input: { orderId: "string" } },
        async () => 1
      );
    // @ts-expect-error the data of a declared error is the type of its Effect Schema
    const wrongData = new Declined({ code: 1 });
    expect([wrongOutput.slug, wrongInput.slug, typeof notSchema]).toEqual([
      "wrong-output",
      "wrong-input",
      "function",
    ]);
    expect(wrongData.type).toBe("card_declined");
  });
});
