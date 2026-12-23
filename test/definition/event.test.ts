/** `defineEvent`: the key of one event, and its payload checked where it is waited for. */
import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { z } from "zod";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import { defineEvent, defineWorkflow } from "../../src/index";
import { testWorkflow } from "../../src/testing/index";
import { recordingContext } from "../support/recording-context";

const approved = defineEvent(
  "order.{orderId}.line.{line}.approved",
  z.object({ by: z.string() })
);
const closed = defineEvent("day-closed", z.object({ day: z.string() }));

const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("the key", () => {
  test("has each part in its place", () => {
    expect(approved({ orderId: "o_1", line: "2" }).event).toBe(
      "order.o_1.line.2.approved"
    );
    expect(closed().event).toBe("day-closed");
  });

  test("keeps a part as it is, also with characters that mean something to a replacement", () => {
    expect(approved({ orderId: "$&", line: "{orderId}" }).event).toBe(
      "order.$&.line.{orderId}.approved"
    );
  });

  test("a part that is missing or empty is an error that names it", () => {
    for (const parts of [{ orderId: "o_1" }, { orderId: "o_1", line: "" }]) {
      expect(thrown(() => approved(parts as never))).toMatchObject({
        code: "strait.invalid_input",
        field: "line",
      });
    }
  });

  test("an event without a key is an error", () => {
    expect(thrown(() => defineEvent("", z.object({})))).toMatchObject({
      code: "strait.invalid_input",
      field: "key",
    });
  });
});

describe("a wait takes the event", () => {
  const parts = { orderId: "o_1", line: "2" };
  const key = "order.o_1.line.2.approved";

  test("step.waitForEvent and step.select, with the timeout and a checked payload", async () => {
    const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) => {
      const first = await step.waitForEvent("first", approved(parts), {
        timeout: "1h",
      });
      const second = await step.select("second", { yes: approved(parts) });
      return [first?.by ?? null, second.value?.by ?? null];
    });
    const run = testWorkflow(flow, { input: null });
    expect((await run.drive()).waits).toMatchObject([
      { kind: "event", event: key, timeoutAt: expect.any(String) },
    ]);
    await run.sendEvent(key, { by: "ana", extra: true });
    expect(await run.sendEvent(key, { by: "bo" })).toMatchObject({
      status: "completed",
      output: ["ana", "bo"],
    });
  });

  test("the Effect API", async () => {
    const flow = defineEffectWorkflow({ slug: "flow" }, (_: null, step) =>
      step
        .waitForEvent("first", approved(parts), { timeout: "1h" })
        .pipe(
          Effect.map(
            Option.match({ onNone: () => "nobody", onSome: ({ by }) => by })
          )
        )
    );
    const run = testWorkflow(flow, { input: null });
    await run.drive();
    expect((await run.sendEvent(key, { by: "ana" })).output).toBe("ana");
    const late = testWorkflow(flow, { input: null });
    await late.drive();
    expect((await late.advance("2h")).output).toBe("nobody");
  });

  test("ctx.waitForEvent sends its key", async () => {
    const { ctx, record } = recordingContext();
    await ctx.waitForEvent(approved(parts), { timeout: "1m" });
    const { named } = await record();
    expect(named("waitForEvent")).toMatchObject([{ event_key: key }]);
  });
});

describe("the payload null is not a timeout", () => {
  const maybe = defineEvent("maybe", z.object({ by: z.string() }).nullable());
  const flow = defineEffectWorkflow({ slug: "flow" }, (_: null, step) =>
    step
      .waitForEvent("wait", maybe(), { timeout: "1h" })
      .pipe(Effect.map(Option.isSome))
  );
  const start = async () => {
    const run = testWorkflow(flow, { input: null });
    await run.drive();
    return run;
  };

  test("the Effect API gives Some(null) for one, and None for the other", async () => {
    expect((await (await start()).sendEvent("maybe", null)).output).toBe(true);
    expect((await (await start()).advance("2h")).output).toBe(false);
  });

  for (const kind of ["wait", "select"] as const) {
    test(`a schema that does not take null refuses it in a ${kind}`, async () => {
      const strict = defineWorkflow({ slug: "flow" }, async (_: null, step) =>
        kind === "wait"
          ? await step.waitForEvent("on", closed())
          : await step.select("on", { closed: closed() })
      );
      const run = testWorkflow(strict, {
        input: null,
        retry: { maxAttempts: 1 },
      });
      await run.drive();
      const { error } = await run.sendEvent("day-closed", null);
      expect(error?.type).toBe("strait.invalid_result");
    });
  }
});
