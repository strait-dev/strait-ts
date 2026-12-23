/**
 * The deadline and the network faults of `testWorkflow`.
 */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { defineEvent } from "../../src/index";
import { testWorkflow } from "../../src/testing/index";
import { defineWorkflow } from "../../src/workflow/index";

const paid = defineEvent("paid.{id}", z.object({ amount: z.number() }));

/** A workflow that undoes its first step when it does not complete, and then waits a day. */
const waiting = (ran: string[]) =>
  defineWorkflow({ slug: "waiting" }, async (_: null, step) => {
    await step.defer("undo", () => {
      ran.push("undo");
    });
    await step.run("charge", () => {
      ran.push("charge");
    });
    await step.waitForEvent("paid", paid({ id: "1" }));
    return "paid";
  });

describe("runTimeout", () => {
  test("the one of the workflow holds when the test gives none", async () => {
    const own = defineWorkflow(
      { slug: "own-timeout", runTimeout: "1h" },
      (_input, step) => step.sleep("wait", "2h")
    );
    const run = testWorkflow(own, {});
    await run.drive();
    expect(await run.advance("3h")).toMatchObject({ status: "timed_out" });
    const longer = testWorkflow(own, { runTimeout: "5h" });
    await longer.drive();
    expect(await longer.advance("3h")).toMatchObject({ status: "completed" });
  });

  test("a run that waits ends timed_out at its deadline, and its cleanup runs", async () => {
    const ran: string[] = [];
    const run = testWorkflow(waiting(ran), {
      input: null,
      now: 0,
      runTimeout: "1h",
    });
    expect(await run.advance("59m")).toMatchObject({ status: "waiting" });
    const outcome = await run.advance("1m");
    expect(outcome).toMatchObject({
      status: "timed_out",
      error: { message: "run timeout exceeded" },
      cleanup: { status: "completed" },
      waits: [],
    });
    expect(outcome.reason).toBeUndefined();
    expect(ran).toEqual(["charge", "undo"]);
    // An event after the end changes nothing.
    expect(await run.sendEvent(paid({ id: "1" }), { amount: 1 })).toMatchObject(
      { status: "timed_out" }
    );
  });

  test("a run that ends before its deadline is not touched by it", async () => {
    const run = testWorkflow(waiting([]), { input: null, runTimeout: "1h" });
    await run.drive();
    await run.sendEvent(paid({ id: "1" }), { amount: 1 });
    expect(await run.advance("2h")).toMatchObject({
      status: "completed",
      output: "paid",
    });
  });

  test("a run that waits for the next try of a step ends too", async () => {
    const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) => {
      await step.run("fails", () => Promise.reject(new Error("down")), {
        retry: { maxAttempts: 5, initialDelay: "1h" },
      });
    });
    const run = testWorkflow(flow, { input: null, runTimeout: "30m" });
    expect(await run.drive()).toMatchObject({ waits: [{ kind: "retry" }] });
    expect(await run.advance("30m")).toMatchObject({ status: "timed_out" });
  });

  test("a step that hangs is stopped in real time", async () => {
    let aborted = false;
    const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) => {
      await step.run(
        "hangs",
        ({ signal }) =>
          new Promise<null>(() => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
          })
      );
    });
    const run = testWorkflow(flow, { input: null, runTimeout: "1s" });
    expect(await run.drive()).toMatchObject({ status: "timed_out" });
    expect(aborted).toBe(true);
  });

  test("a timeout that Strait does not take is refused", () => {
    expect(() =>
      testWorkflow(waiting([]), { input: null, runTimeout: 10 })
    ).toThrow("runTimeout");
    expect(() =>
      testWorkflow(waiting([]), { input: null, runTimeout: "31d" })
    ).toThrow("runTimeout");
  });
});

describe("dropConnection", () => {
  test.each(["after_save", "before_save"] as const)(
    "a save without an answer is sent again, and its function runs once: %s",
    async (when) => {
      let charged = 0;
      const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) => {
        const first = await step.run("charge", () => {
          charged += 1;
          return charged;
        });
        return step.run("ship", () => first + 1);
      });
      const run = testWorkflow(flow, { input: null });
      run.dropConnection({ when });
      expect(await run.drive()).toMatchObject({
        status: "completed",
        output: 2,
        calls: 1,
      });
      expect(charged).toBe(1);
      expect(run.journal().map(({ name }) => name)).toEqual(["charge", "ship"]);
    }
  );
});
