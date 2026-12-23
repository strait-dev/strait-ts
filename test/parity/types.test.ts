/**
 * The types of the Effect API of workflows, and the misuse the compiler refuses. Each `@ts-expect-error` is a test:
 * `bun run typecheck` fails when the line it marks compiles.
 */
import { describe, expect, expectTypeOf, test } from "bun:test";
import { Context, Effect, Option, Schema } from "effect";
import type {
  AnyWorkflow,
  EffectStep,
  InputOf,
  OutputOf,
  StandardSchema,
  UndeclaredError,
} from "../../src/effect/index";
import {
  defineError,
  defineWorkflow,
  WorkflowError,
} from "../../src/effect/index";
import { serve } from "../../src/serve";
import { defineWorkflow as definePromiseWorkflow } from "../../src/workflow/index";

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

const CardDeclined = defineError("card_declined", { retry: false });
const EPOCH = new Date(0);
const Timeout = defineError("timeout");

class Mailer extends Context.Service<
  Mailer,
  { readonly send: (to: string) => Effect.Effect<boolean> }
>()("test/Mailer") {}

const child = defineWorkflow(
  { name: "child", errors: [Timeout] },
  (input: { readonly id: string }) => Effect.succeed({ id: input.id, at: 1 })
);

describe("Effect API types", () => {
  test("defineWorkflow of @strait/ts/effect carries the input and output types, and is a workflow of either flavor", () => {
    const flow = defineWorkflow(
      { name: "typed", errors: [CardDeclined] },
      (input: { readonly id: string }, step) =>
        step.run("load", Effect.succeed({ id: input.id, at: new Date() }))
    );
    expectTypeOf<InputOf<typeof flow>>().toEqualTypeOf<{
      readonly id: string;
    }>();
    expectTypeOf<OutputOf<typeof flow>>().toEqualTypeOf<{
      id: string;
      at: string;
    }>();
    const any: AnyWorkflow = flow;
    expect(any.name).toBe("typed");
    expect(typeof serve({ workflows: [flow, child], signingSecret: "s" })).toBe(
      "function"
    );
    const parent = definePromiseWorkflow(
      { name: "parent" },
      async (_input: unknown, step) => step.invoke("call", flow, { id: "1" })
    );
    expectTypeOf<OutputOf<typeof parent>>().toEqualTypeOf<{
      id: string;
      at: string;
    }>();
  });

  test("SDK-115: a step fails with UndeclaredError and the declared errors of its code, which catchTag takes", () => {
    defineWorkflow({ name: "errors" }, (_input: unknown, step: EffectStep) => {
      const declined = step.run(
        "charge",
        Effect.fail(new CardDeclined()).pipe(Effect.as(1))
      );
      expectTypeOf<Effect.Error<typeof declined>>().toEqualTypeOf<
        UndeclaredError | InstanceType<typeof CardDeclined>
      >();
      // A failure that is not a workflow error is saved as an undeclared error: the code gets a WorkflowError.
      const plain = step.run("plain", Effect.fail("late" as const));
      expectTypeOf<
        Effect.Error<typeof plain>
      >().toEqualTypeOf<UndeclaredError>();
      const caught = declined.pipe(
        Effect.catchTag("card_declined", (error) =>
          Effect.succeed(error.data === undefined ? 0 : 1)
        )
      );
      expectTypeOf<
        Effect.Error<typeof caught>
      >().toEqualTypeOf<UndeclaredError>();
      const undeclared = plain.pipe(
        Effect.catchTag("WorkflowError", (error) =>
          Effect.succeed(error.type ?? "none")
        )
      );
      expectTypeOf<Effect.Error<typeof undeclared>>().toEqualTypeOf<never>();
      const wrongTag = declined.pipe(
        // @ts-expect-error a step of this code never fails with a timeout
        Effect.catchTag("timeout", () => Effect.succeed(0))
      );
      return Effect.zip(caught, wrongTag);
    });
  });

  test("the value of a step is what JSON makes of it, or what its schema gives", () => {
    defineWorkflow({ name: "values" }, (_input: unknown, step) =>
      Effect.gen(function* () {
        const at = yield* step.run("at", Effect.succeed(EPOCH));
        expectTypeOf(at).toEqualTypeOf<string>();
        const tried = yield* step.run("tried", (info) =>
          Effect.succeed(info.attempt)
        );
        expectTypeOf(tried).toEqualTypeOf<number>();
        const checked = yield* step.run("checked", Effect.succeed(2), {
          schema: positive,
        });
        expectTypeOf(checked).toEqualTypeOf<number>();
        const event = yield* step.waitForEvent("paid", {
          event: "order.paid",
          timeout: "1h",
        });
        expectTypeOf(event).toEqualTypeOf<Option.Option<unknown>>();
        const patched = yield* step.patched("v2");
        expectTypeOf(patched).toEqualTypeOf<boolean>();
        return Option.getOrNull(event);
      })
    );
  });

  test("invoke takes the input of its target and gives its output, failing with the target's declared errors", () => {
    defineWorkflow({ name: "parent" }, (_input: unknown, step) => {
      const called = step.invoke("call", child, { id: "1" });
      expectTypeOf<Effect.Success<typeof called>>().toEqualTypeOf<{
        id: string;
        at: number;
      }>();
      expectTypeOf<Effect.Error<typeof called>>().toEqualTypeOf<
        UndeclaredError | InstanceType<typeof Timeout>
      >();
      // @ts-expect-error the input of the child has an id
      const wrong = step.invoke("wrong", child, { name: "1" });
      return Effect.zip(called, wrong);
    });
  });

  test("all and race give the values of their branches by label, with the failures and services of the branches", () => {
    defineWorkflow({ name: "groups" }, (_input: unknown, step) =>
      Effect.gen(function* () {
        const both = yield* step.all("both", {
          a: (branch) => branch.run("a", Effect.succeed(1)),
          b: (branch) => branch.run("b", Effect.succeed("two")),
        });
        expectTypeOf(both).toEqualTypeOf<{ a: number; b: string }>();
        const list = yield* step.all("list", [
          (branch) => branch.run("a", Effect.succeed(1)),
          (branch) => branch.run("b", Effect.succeed(true)),
        ]);
        expectTypeOf(list).toEqualTypeOf<[number, boolean]>();
        const fastest = yield* step.race("fastest", {
          eu: (branch) => branch.run("call", Effect.succeed(1)),
          us: (branch) => branch.run("call", Effect.succeed("two")),
        });
        expectTypeOf(fastest).toEqualTypeOf<
          | { readonly label: "eu"; readonly value: number }
          | { readonly label: "us"; readonly value: string }
        >();
        const picked = yield* step.select("pick", {
          approved: { event: "approved" },
          later: { sleep: "1d" },
        });
        expectTypeOf(picked.label).toEqualTypeOf<"approved" | "later">();
        return null;
      })
    );
  });

  test("an Effect Schema as it is gives the types of the input, the output, a step and the data of a declared error", () => {
    const Order = Schema.Struct({
      orderId: Schema.String,
      total: Schema.NumberFromString,
    });
    const Amount = Schema.Struct({ amount: Schema.Number });
    const Declined = defineError("card_declined", {
      data: Schema.Struct({ code: Schema.String }),
      retry: false,
    });
    const charge = defineWorkflow(
      { name: "charge", input: Order, output: Amount, errors: [Declined] },
      (order, step) =>
        Effect.gen(function* () {
          expectTypeOf(order).toEqualTypeOf<{
            readonly orderId: string;
            readonly total: number;
          }>();
          const fee = yield* step.run("fee", Effect.succeed({ amount: 1 }), {
            schema: Amount,
          });
          expectTypeOf(fee).toEqualTypeOf<{ readonly amount: number }>();
          const paid = yield* step.waitForEvent("paid", {
            event: "order.paid",
            schema: Amount,
          });
          expectTypeOf(paid).toEqualTypeOf<
            Option.Option<{ readonly amount: number }>
          >();
          if (fee.amount > order.total) {
            return yield* Effect.fail(new Declined({ code: "fraud" }));
          }
          return { amount: order.total + fee.amount };
        })
    );
    // A caller sends and gets the encoded side: the total is a string on the wire and a number in the code.
    expectTypeOf<InputOf<typeof charge>>().toEqualTypeOf<{
      readonly orderId: string;
      readonly total: string;
    }>();
    expectTypeOf<OutputOf<typeof charge>>().toEqualTypeOf<{
      readonly amount: number;
    }>();
    const wrongOutput = defineWorkflow(
      { name: "wrong-output", output: Amount },
      // @ts-expect-error the code gives the type of the output schema
      () => Effect.succeed({ amount: "1" })
    );
    expect(wrongOutput.name).toBe("wrong-output");
  });

  test("SDK-115: a declared error stays in the errors of a workflow next to the errors of its other steps, so catchTag takes it", () => {
    const Declined = defineError("card_declined", {
      data: Schema.Struct({ code: Schema.String }),
      retry: false,
    });
    const charge = (orderId: string) =>
      orderId === ""
        ? Effect.fail(new Declined({ code: "no_order" }))
        : Effect.succeed({ id: orderId });
    const flow = defineWorkflow(
      { name: "flow", errors: [Declined] },
      (_input: unknown, step) => {
        const both = Effect.gen(function* () {
          const charged = yield* step.run("charge", charge("ord_1"));
          const shipped = yield* step.waitForEvent("shipped", {
            event: "order.shipped",
          });
          return Option.isSome(shipped) ? charged.id : "none";
        });
        expectTypeOf<Effect.Error<typeof both>>().toEqualTypeOf<
          UndeclaredError | InstanceType<typeof Declined>
        >();
        return both.pipe(
          Effect.catchTag("card_declined", (declined) =>
            Effect.succeed(declined.data.code)
          )
        );
      }
    );
    expect(flow.name).toBe("flow");
  });

  test("SDK-115: an all of two branches, one failing with a declared error, keeps that error so catchTag takes it", () => {
    const Declined = defineError("conformance_declined", {
      data: Schema.Struct({ reason: Schema.String }),
      retry: false,
    });
    const flow = defineWorkflow(
      { name: "flow", errors: [Declined] },
      (_input: unknown, step) => {
        const all = step.all("checks", {
          ok: (branch) =>
            branch.run(
              "ok",
              Effect.sync(() => ({ ok: true }))
            ),
          declined: (branch) =>
            branch.run(
              "decline",
              Effect.fail(new Declined({ reason: "conformance" }))
            ),
        });
        expectTypeOf<Effect.Error<typeof all>>().toEqualTypeOf<
          UndeclaredError | InstanceType<typeof Declined>
        >();
        return all.pipe(
          Effect.as("passed"),
          Effect.catchTag("conformance_declined", (declined) =>
            Effect.succeed(declined.data.reason)
          )
        );
      }
    );
    expect(flow.name).toBe("flow");
  });

  test("misuse the compiler refuses", () => {
    // @ts-expect-error the code of a workflow is an Effect in @strait/ts/effect, not a Promise
    defineWorkflow({ name: "promise" }, async () => 1);
    // A workflow needs no service: its code provides what it uses.
    type HandlerOf = Parameters<
      typeof defineWorkflow<unknown, boolean, never>
    >[1];
    expectTypeOf<
      (
        input: unknown,
        step: EffectStep
      ) => Effect.Effect<boolean, never, Mailer>
    >().not.toExtend<HandlerOf>();
    expectTypeOf<
      (input: unknown, step: EffectStep) => Effect.Effect<boolean>
    >().toExtend<HandlerOf>();
    defineWorkflow({ name: "provided" }, () =>
      Mailer.use((mailer) => mailer.send("a@example.com")).pipe(
        Effect.provideService(Mailer, { send: () => Effect.succeed(true) })
      )
    );
    const misuse = (step: EffectStep) => {
      const nap = step.sleep(
        "nap",
        // @ts-expect-error a duration is a number of milliseconds or a number with ms, s, m, h or d
        "1 day"
      );
      const named = step.run(
        // @ts-expect-error a step name is text
        1,
        Effect.succeed(1)
      );
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off
      const value = step.run(
        "value",
        // @ts-expect-error the code of a step is an Effect, or a function that gives one
        1
      );
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off
      const none = step.all(
        "none",
        // @ts-expect-error an all takes branches: a list or an object of functions of a step
        1
      );
      // The misused steps have unknown types; each line above is the test.
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off
      return [nap, named, value, none].length;
    };
    expect(typeof misuse).toBe("function");
    // @ts-expect-error a declared error has a type
    const untyped = () => defineError();
    expect(typeof untyped).toBe("function");
    expect(new WorkflowError("x")).toBeInstanceOf(Error);
  });
});
