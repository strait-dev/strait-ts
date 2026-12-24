/** What the test engine and `testJob` do at their edges: waits in a select, crashes, retry policies and wrong options. */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import type { Duration } from "../../src/duration";
import { defineJob } from "../../src/job/define";
import type { JournalRow, TestWorkflowOptions } from "../../src/testing/index";
import {
  TestEngineError,
  testJob,
  testWorkflow,
} from "../../src/testing/index";
import { fits, nextTry, retryDelay } from "../../src/testing/rules";
import type { Step } from "../../src/workflow/index";
import {
  defineError,
  defineWorkflow,
  WorkflowError,
} from "../../src/workflow/index";
import type { RetryPolicy, StepWrite } from "../../src/workflow/protocol/wire";
import { rejection } from "../client/flavors";

const T0 = "2026-01-01T00:00:00.000Z";
const at = (ms: number): string => new Date(Date.parse(T0) + ms).toISOString();
const SECOND = 1000;
const HOUR = 3_600_000;

const start = (
  code: (step: Step) => unknown,
  options: Partial<TestWorkflowOptions> = {}
) =>
  testWorkflow(
    defineWorkflow({ slug: "flow" }, (_input: unknown, step) => code(step)),
    undefined,
    { now: T0, ...options }
  );

const job = defineJob(
  { slug: "resize", input: z.object({ n: z.number() }) },
  (input) => input.n
);

const codeOf = (error: unknown): string => {
  expect(error).toBeInstanceOf(TestEngineError);
  return (error as TestEngineError).code;
};

describe("a select in the test engine", () => {
  const first = (step: Step) =>
    step.select("first", {
      late: { sleep: "2h" },
      until: { until: at(3 * HOUR) },
      paid: { event: "paid", timeout: "1h", filter: { eq: [["n", 1]] } },
      child: { invoke: job, input: { n: 1 } },
    });

  test("shows each of its waits with its label, and ends by the first time that comes", async () => {
    const run = await start(first);
    const waiting = await run.drive();
    expect(waiting.waits).toEqual([
      { kind: "sleep", step: "first", label: "late", until: at(2 * HOUR) },
      { kind: "sleep", step: "first", label: "until", until: at(3 * HOUR) },
      {
        kind: "event",
        step: "first",
        label: "paid",
        event: "paid",
        filter: { eq: [["n", "1"]] },
        timeoutAt: at(HOUR),
      },
      {
        kind: "invoke",
        step: "first",
        label: "child",
        target: { kind: "job", slug: "resize" },
        input: { n: 1 },
      },
    ]);
    const done = await run.advance();
    expect(done).toMatchObject({
      status: "completed",
      output: { label: "paid", value: null },
      now: at(HOUR),
      waits: [],
    });
  });

  test("an event that fits, a child by its label, and a time that passed each win under their label", async () => {
    const byEvent = await start(first);
    await byEvent.drive();
    expect((await byEvent.sendEvent({ event: "paid" }, { n: 2 })).status).toBe(
      "waiting"
    );
    expect(
      (await byEvent.sendEvent({ event: "paid" }, { n: 1 })).output
    ).toEqual({
      label: "paid",
      value: { n: 1 },
    });

    const byChild = await start(first);
    await byChild.drive();
    expect(
      (await byChild.resolveInvoke("first", job, { output: 7, label: "child" }))
        .output
    ).toEqual({ label: "child", value: 7 });

    const passed = await start((step) =>
      step.select("s", {
        past: { until: at(-1) },
        later: { sleep: "1h" },
      })
    );
    expect((await passed.drive()).output).toEqual({
      label: "past",
      value: undefined,
    } as never);
  });

  test("a child is found without a label only when the select has one invoke", async () => {
    const run = await start((step) =>
      step.select("two", {
        a: { invoke: job, input: { n: 1 } },
        b: { invoke: job, input: { n: 2 } },
      })
    );
    await run.drive();
    expect(
      codeOf(await rejection(run.resolveInvoke("two", job, { output: 1 })))
    ).toBe("strait.test_no_wait");
    const wrongLabel = await rejection(
      run.resolveInvoke("two", job, { output: 1, label: "c" })
    );
    expect((wrongLabel as unknown as Error).message).toContain(
      'with the label "c"'
    );
    // The message says what the run does wait for.
    expect((wrongLabel as unknown as Error).message).toContain(
      'invoke "two" (a)'
    );
    expect(
      (await run.resolveInvoke("two", job, { output: 2, label: "b" })).output
    ).toEqual({ label: "b", value: 2 });

    const one = await start((step) =>
      step.select("one", {
        child: { invoke: job, input: { n: 1 } },
        late: { sleep: "1h" },
      })
    );
    await one.drive();
    expect((await one.resolveInvoke("one", job, { output: 1 })).output).toEqual(
      {
        label: "child",
        value: 1,
      }
    );
  });

  test("the failure of a child reaches the code with its run", async () => {
    const TooBig = defineError("too_big", {
      data: Schema.Struct({ most: Schema.Number }),
    });
    const child = defineJob(
      { slug: "big", input: Schema.Struct({}), errors: [TooBig] },
      async () => 1
    );
    const run = await start(async (step) => {
      try {
        await step.invoke("child", child, {});
      } catch (error) {
        const { type, data, childRunId } = error as WorkflowError;
        return { type, data, childRunId };
      }
    });
    await run.drive();
    const done = await run.resolveInvoke("child", child, {
      error: new TooBig({ most: 3 }, "no"),
    });
    expect(done.output).toMatchObject({ type: "too_big", data: { most: 3 } });
    expect((done.output as { childRunId?: string }).childRunId).toBeString();
  });
});

describe("a wait that has nothing to wait for", () => {
  test("a sleep of 0 and a time that passed end as they open", async () => {
    const run = await start(async (step) => {
      await step.sleep("none", 0);
      await step.sleepUntil("past", at(-HOUR));
      return "done";
    });
    expect(await run.drive()).toMatchObject({
      status: "completed",
      output: "done",
      now: T0,
    });
  });

  test("a kept event is taken once, by the first wait that fits", async () => {
    const run = await start(async (step) => {
      const one = await step.waitForEvent("one", { event: "e" });
      const two = await step.waitForEvent("two", { event: "e", timeout: "1h" });
      return { one, two };
    });
    await run.sendEvent({ event: "e" }, { n: 1 });
    expect((await run.drive()).status).toBe("waiting");
    expect((await run.advance("1h")).output).toEqual({
      one: { n: 1 },
      two: null,
    });
    // An event after the end changes nothing.
    expect((await run.sendEvent({ event: "e" }, { n: 2 })).status).toBe(
      "completed"
    );
  });
});

describe("large values in the test engine", () => {
  test("an input and an output over the inline limit arrive whole", async () => {
    const text = "x".repeat(300_000);
    const run = testWorkflow(
      defineWorkflow({ slug: "flow" }, (input: { text: string }) => ({
        back: input.text,
      })),
      { text },
      { now: T0 }
    );
    expect((await (await run).drive()).output).toEqual({ back: text });
  });
});

describe("calls that end badly", () => {
  test("a function that throws outside a step is called again by the policy, then the run is a dead letter", async () => {
    let calls = 0;
    const run = await start(
      () => {
        calls += 1;
        throw new Error("no luck");
      },
      { retry: { maxAttempts: 3, backoff: "linear", initialDelay: "2s" } }
    );
    expect((await run.drive()).waits).toEqual([
      { kind: "call", at: at(2 * SECOND) },
    ]);
    const second = await run.advance();
    expect(second.waits).toEqual([{ kind: "call", at: at(6 * SECOND) }]);
    const last = await run.advance();
    expect(last).toMatchObject({
      status: "dead_letter",
      reason: "job_error",
      calls: 3,
      error: { message: "no luck" },
    });
    expect(calls).toBe(3);
    // A run that ended stays ended.
    expect((await run.advance("1h")).calls).toBe(3);
  });

  test("a crash that names a step waits for the save of that step", async () => {
    const ran: string[] = [];
    const run = await start(async (step) => {
      await step.run("a", () => ran.push("a"));
      await step.run("b", () => ran.push("b"));
      return "done";
    });
    run.crash({ step: "b", when: "before_save" });
    const crashed = await run.drive();
    // The save of `a` was progress, so the next call comes at once and runs `b` again.
    expect(crashed).toMatchObject({ status: "completed", calls: 2 });
    expect(ran).toEqual(["a", "b", "b"]);
  });

  test("crashes with no progress are a dead letter with the reason crash", async () => {
    const run = await start((step) => step.run("a", () => 1), {
      retry: { maxAttempts: 2 },
    });
    run.crash({ when: "before_save" });
    await run.drive();
    run.crash({ when: "before_save" });
    expect(await run.advance()).toMatchObject({
      status: "dead_letter",
      reason: "crash",
    });
  });

  test("a failing cleanup is told apart from the run, which keeps its end", async () => {
    const run = await start(async (step) => {
      await step.defer("undo", () => {
        throw new WorkflowError("cannot undo", { retry: false });
      });
      return "done";
    });
    const done = await run.drive();
    expect(done.status).toBe("completed");
    expect(done.cleanup).toMatchObject({
      status: "failed",
      journal: [{ name: "undo", type: "cleanup", state: "failed" }],
    });
  });
});

describe("the tries of a cleanup", () => {
  const cleanups = (fails: number, seen: string[]) => async (step: Step) => {
    await step.defer("release", () => {
      seen.push("release");
    });
    await step.defer("undo", ({ attempt }) => {
      seen.push(`undo ${attempt}`);
      if (attempt <= fails) {
        throw new Error("not yet");
      }
    });
    return "done";
  };

  test("a cleanup that fails is tried again until it works, before the next one", async () => {
    const seen: string[] = [];
    const run = await start(cleanups(2, seen));
    const done = await run.drive();
    expect(seen).toEqual(["undo 1", "undo 2", "undo 3", "release"]);
    expect(done).toMatchObject({
      status: "completed",
      cleanup: {
        status: "completed",
        journal: [
          { name: "undo", type: "cleanup", state: "completed", attempt: 3 },
          { name: "release", type: "cleanup", state: "completed" },
        ],
      },
    });
  });

  test("one that used up the tries of the workflow fails, and the next one runs", async () => {
    const seen: string[] = [];
    const run = await start(cleanups(9, seen), { retry: { maxAttempts: 2 } });
    const { cleanup } = await run.drive();
    expect(seen).toEqual(["undo 1", "undo 2", "release"]);
    expect(cleanup).toMatchObject({
      status: "failed",
      error: { type: "strait.cleanup_failed" },
    });
  });

  test("WFL-150: a try that would start after the 5 minutes of the cleanup run is not made, and the next cleanup runs", async () => {
    const triesWith = async (initialDelay: Duration) => {
      const seen: string[] = [];
      const run = await start(cleanups(9, seen), {
        retry: { maxAttempts: 9, backoff: "fixed", initialDelay },
      });
      const { cleanup } = await run.drive();
      expect(cleanup?.status).toBe("failed");
      return seen;
    };
    expect(await triesWith("5m")).toEqual(["undo 1", "release"]);
    expect(await triesWith("299s")).toEqual(["undo 1", "undo 2", "release"]);
    // The waits of all tries count together.
    expect(await triesWith("2m")).toEqual([
      "undo 1",
      "undo 2",
      "undo 3",
      "release",
    ]);
  });
});

describe("a run that starts from a journal", () => {
  test("a try that waits is tried when the time it still had comes", async () => {
    const row: JournalRow = {
      name: "a",
      type: "run",
      state: "running",
      attempt: 1,
      error: { message: "the first try" },
      retry_in_ms: 5000,
    };
    const run = await start((step) => step.run("a", () => "second try"), {
      journal: [row],
    });
    expect(await run.drive()).toMatchObject({
      status: "queued",
      waits: [{ kind: "retry", step: "a", attempt: 2, at: at(5000) }],
    });
    expect((await run.advance(4999)).status).toBe("queued");
    expect((await run.advance(1)).output).toBe("second try");
  });
});

describe("options the engine cannot use", () => {
  const cases: readonly (readonly [
    string,
    Partial<TestWorkflowOptions>,
    string,
  ])[] = [
    ["a time that is none", { now: "yesterday" }, "strait.test_invalid_option"],
    ["a code version", { codeVersion: " v1" }, "strait.test_invalid_option"],
    [
      "a row with no type",
      { journal: [{ name: "a", state: "completed" } as never] },
      "strait.test_invalid_journal",
    ],
  ];
  for (const [what, options, code] of cases) {
    test(`${what} fails with ${code}`, async () => {
      const made = async () => (await start(() => 1, options)).drive();
      expect(codeOf(await rejection(made()))).toBe(code);
    });
  }

  test("an input that is not JSON fails with strait.test_not_json", () => {
    const flow = defineWorkflow({ slug: "flow" }, (_input: unknown) => 1);
    let error: unknown;
    try {
      testWorkflow(flow, { n: 1n });
    } catch (thrown) {
      error = thrown;
    }
    expect(codeOf(error)).toBe("strait.test_not_json");
  });

  test("a duration, an event and new code it cannot use fail, and the run is unharmed", async () => {
    const run = await start((step) => step.sleep("nap", "90s"));
    await run.drive();
    for (const by of ["soon", -1, Number.NaN]) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(codeOf(await rejection(run.advance(by as Duration)))).toBe(
        "strait.test_invalid_option"
      );
    }
    expect(
      codeOf(await rejection(run.sendEvent({ event: "e" }, { n: 1n as never })))
    ).toBe("strait.test_not_json");
    const other = defineWorkflow({ slug: "other" }, () => 1);
    expect(() => run.replaceCode(other)).toThrow('the run is of "flow"');
    expect((await run.advance("1.5m")).status).toBe("completed");
  });
});

describe("the filter of an event, as Strait compares it", () => {
  const payload = { a: { b: 5, t: true, s: "x", n: null }, list: [1] };
  const cases: readonly (readonly [string, object, boolean])[] = [
    ["a number by its value", { eq: [["a.b", "5.0"]] }, true],
    ["a number is not its spelling", { eq: [["a.b", "05"]] }, false],
    ["true by its text", { eq: [["a.t", "true"]] }, true],
    [
      "null and a missing field are <nil>",
      {
        eq: [
          ["a.n", "<nil>"],
          ["a.z", null],
        ],
      },
      true,
    ],
    ["a list is never equal", { eq: [["list", "1"]] }, false],
    ["a path does not enter a list", { has: ["list.0"] }, false],
    ["ne of the same value", { ne: [["a.s", "x"]] }, false],
    ["ne of another value", { ne: [["a.s", "y"]] }, true],
    ["has a field that is null", { has: ["a.n"] }, true],
    ["has no such field", { has: ["a.b", "a.z"] }, false],
    ["every condition must hold", { eq: [["a.b", 5]], has: ["gone"] }, false],
  ];
  for (const [what, filter, wanted] of cases) {
    test(what, () => {
      expect(fits(filter as never, payload)).toBe(wanted);
    });
  }

  test("a payload that is no object fits only a wait with no filter", () => {
    for (const value of [null, 1, [1]]) {
      expect(fits({}, value)).toBe(false);
      expect(fits(undefined, value)).toBe(true);
    }
  });
});

describe("the retry policy, as Strait counts it", () => {
  const delays = (policy: RetryPolicy, tries: number) =>
    Array.from({ length: tries }, (_, i) => retryDelay(policy, i + 1) / SECOND);

  test("the delays of each backoff, up to the most", () => {
    expect(delays({}, 4)).toEqual([1, 2, 4, 8]);
    expect(delays({ backoff: "fixed", initial_delay_secs: 3 }, 3)).toEqual([
      3, 3, 3,
    ]);
    expect(
      delays({ backoff: "linear", initial_delay_secs: 2, max_delay_secs: 5 }, 4)
    ).toEqual([2, 4, 5, 5]);
    expect(delays({ backoff: "custom", delays_secs: [5, 60] }, 3)).toEqual([
      5, 60, 60,
    ]);
    // Without a most of its own the delay stops at an hour.
    expect(retryDelay({}, 40)).toBe(HOUR);
    expect(retryDelay({}, 0)).toBe(SECOND);
  });

  const failed = (over: Partial<StepWrite> = {}): StepWrite =>
    ({
      name: "a",
      type: "run",
      state: "failed",
      error: { message: "no" },
      ...over,
    }) as StepWrite;

  test("a try is given until the attempts are used, by the policy of the step before the one of the workflow", () => {
    expect(nextTry(failed(), 2, {})).toBe(2000);
    expect(nextTry(failed(), 3, {})).toBeUndefined();
    expect(
      nextTry(failed({ retry: { max_attempts: 5 } }), 3, { max_attempts: 1 })
    ).toBe(4000);
    expect(nextTry(failed(), 1, { retry_on: ["unreachable"] })).toBeUndefined();
    expect(nextTry(failed(), 1, { retry_on: ["job_error"] })).toBe(1000);
  });

  test("an error that says when, or that no try can help, is followed", () => {
    const error = (body: object) =>
      failed({ error: { message: "no", ...body } });
    expect(nextTry(error({ retry_after_ms: 9000 }), 1, {})).toBe(9000);
    expect(nextTry(error({ retry_after_ms: 10 }), 1, {})).toBe(1000);
    expect(nextTry(error({ retry: false }), 1, {})).toBeUndefined();
    expect(nextTry(error({ type: "strait.not_json" }), 1, {})).toBeUndefined();
    expect(nextTry(failed({ type: "sleep" }), 1, {})).toBeUndefined();
    // A cleanup has tries as a step has, by the policy of the workflow.
    expect(nextTry(failed({ type: "cleanup" }), 1, {})).toBe(1000);
    expect(nextTry(failed({ type: "cleanup" }), 3, {})).toBeUndefined();
  });
});

describe("testJob", () => {
  const Declined = defineError("card_declined", { retry: false });

  test("a declared error keeps its type, data and retry; a plain error is retryable", async () => {
    const declined = defineJob({ slug: "pay", input: Schema.Unknown }, () => {
      throw new Declined("no funds");
    });
    expect(await testJob(declined, undefined)).toMatchObject({
      status: "failed",
      error: {
        type: "card_declined",
        message: "no funds",
        retry: false,
        retryable: false,
      },
    });
    const broken = defineJob({ slug: "pay", input: Schema.Unknown }, () => {
      throw new Error("the bank is down");
    });
    const result = await testJob(broken, undefined);
    expect(result).toMatchObject({
      status: "failed",
      error: { retryable: true },
    });
    expect(result.status === "failed" && result.error.message).toContain(
      "the bank is down"
    );
    expect(result.status === "failed" && result.error.type).toBeUndefined();
  });

  test("an input that does not match its schema fails with no retry, and the job does not run", async () => {
    let ran = false;
    const typed = defineJob(
      { slug: "pay", input: Schema.Struct({ amount: Schema.Number }) },
      () => {
        ran = true;
      }
    );
    const result = await testJob(typed, { amount: "ten" } as never);
    expect(result).toMatchObject({
      status: "failed",
      error: { retryable: false },
    });
    expect(ran).toBe(false);
  });

  test("the attempt, the last checkpoint and the secrets are what the options say", async () => {
    const seen = defineJob(
      { slug: "pay", input: Schema.Unknown },
      async (_input: unknown, ctx) => ({
        attempt: ctx.attempt,
        last: ctx.lastCheckpoint,
        key: await ctx.secrets.KEY,
      })
    );
    expect(
      await testJob(seen, undefined, {
        attempt: 3,
        lastCheckpoint: { at: 2 },
        secrets: { KEY: "s" },
      })
    ).toMatchObject({ output: { attempt: 3, last: { at: 2 }, key: "s" } });
  });

  test("a job that defineJob did not make is a failure, never a pass", async () => {
    const result = await testJob(
      { kind: "job", slug: "fake" } as never,
      undefined as never
    );
    expect(result).toMatchObject({
      status: "failed",
      error: { retryable: false },
      calls: [],
    });
    expect(result.status === "failed" && result.error.message).toContain(
      "was not made by defineJob"
    );
  });
});
