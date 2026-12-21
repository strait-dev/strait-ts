import { describe, expect, expectTypeOf, test } from "bun:test";
import type {
  Jsonified,
  RaceResult,
  StandardSchema,
  WorkflowDefinition,
} from "../../src/workflow/index";
import { defineWorkflow } from "../../src/workflow/index";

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
      { name: "typed" },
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
      WorkflowDefinition<{ id: string }, { id: string; at: string }>
    >();
    expect(flow.name).toBe("typed");
  });

  test("misuse of the step API does not compile", () => {
    const flow = defineWorkflow({ name: "misuse" }, async (_input, step) => {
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
      // @ts-expect-error a workflow needs a name
      defineWorkflow({}, () => 1)
    ).toThrow("is not valid");
    expect(flow.name).toBe("misuse");
  });
});
