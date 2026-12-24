/**
 * The test engine of `@strait/ts/testing` (PR 13): a workflow runs on the production core against Strait in memory,
 * with a clock that moves only when the test says so, and a job runs on an in-memory run API.
 *
 * Every test runs offline: `STRAIT_TEST=1`, no key, and a `fetch` that fails the test if anything calls it. Each run
 * is timed and must end in well under a second.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { Schema } from "effect";
import replayFile from "../../contracts/protocol/workflow/v1/testdata/vectors/replay.json";
import { defineJob } from "../../src/job/define";
import type { JournalRow, TestOutcome } from "../../src/testing/index";
import {
  TestEngineError,
  testJob,
  testWorkflow,
} from "../../src/testing/index";
import type { Step } from "../../src/workflow/index";
import {
  defineError,
  defineWorkflow,
  WorkflowError,
} from "../../src/workflow/index";
import { Counter } from "../workflow/counter";

/** The time every run starts at. */
const T0 = "2026-01-01T00:00:00.000Z";
/** A time after T0, as an ISO string. */
const at = (ms: number): string => new Date(Date.parse(T0) + ms).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How long one test may take: the engine runs in milliseconds. */
const RUN_BUDGET_MS = 1000;

const realFetch = globalThis.fetch;
const env = { test: process.env.STRAIT_TEST, key: process.env.STRAIT_API_KEY };
const network: string[] = [];
let started = 0;

beforeAll(() => {
  process.env.STRAIT_TEST = "1";
  delete process.env.STRAIT_API_KEY;
  globalThis.fetch = ((input: string | URL | Request) => {
    network.push(String(input instanceof Request ? input.url : input));
    return Promise.reject(
      new Error("the test engine must not reach a network")
    );
  }) as typeof globalThis.fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  if (env.test === undefined) {
    delete process.env.STRAIT_TEST;
  } else {
    process.env.STRAIT_TEST = env.test;
  }
  if (env.key !== undefined) {
    process.env.STRAIT_API_KEY = env.key;
  }
});

beforeEach(() => {
  network.length = 0;
  started = performance.now();
});

afterEach(() => {
  expect(network).toEqual([]);
  expect(performance.now() - started).toBeLessThan(RUN_BUDGET_MS);
});

/** The error a promise rejects with. */
const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("the promise did not reject");
};

/** The error a function throws. */
const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("the function did not throw");
};

/** The code of a check: a TestEngineError, or a message when it is not one. */
const codeOf = (error: unknown): string =>
  error instanceof TestEngineError
    ? error.code
    : `not a TestEngineError: ${String(error)}`;

describe("SDK-158: the test engine", () => {
  test("SDK-158: a step runs once, its result is saved in the journal, and the next call replays it", async () => {
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "checkout" },
      async (input: { orderId: string }, step) => {
        const charge = await step.run("charge", () => {
          ran.add("charge");
          return { id: `ch_${input.orderId}` };
        });
        await step.sleep("nap", "1h");
        return step.run("ship", () => {
          ran.add("ship");
          return { charge: charge.id };
        });
      }
    );
    const run = testWorkflow(flow, { orderId: "1" }, { now: T0 });
    expect(await run.drive()).toEqual({
      status: "waiting",
      calls: 1,
      now: T0,
      waits: [{ kind: "sleep", step: "nap", until: at(HOUR) }],
    });
    expect(run.journal()).toEqual([
      {
        name: "charge",
        type: "run",
        state: "completed",
        result: { id: "ch_1" },
      },
      { name: "nap", type: "sleep", state: "waiting" },
    ]);
    const done = await run.advance("1h");
    expect(done).toEqual({
      status: "completed",
      calls: 2,
      now: at(HOUR),
      output: { charge: "ch_1" },
      waits: [],
    });
    expect(ran.get("charge")).toBe(1);
    expect(ran.get("ship")).toBe(1);
    expect(run.journal().map((row) => [row.name, row.state])).toEqual([
      ["charge", "completed"],
      ["nap", "completed"],
      ["ship", "completed"],
    ]);
  });

  test("SDK-158: a run starts from saved step results: their functions do not run, and the code gets the saved values", async () => {
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "checkout" },
      async (_input: unknown, step) => {
        const charge = await step.run("charge", () => {
          ran.add("charge");
          return { id: "ch_new" };
        });
        return step.run("ship", () => {
          ran.add("ship");
          return { shipped: charge.id };
        });
      }
    );
    const journal: JournalRow[] = [
      {
        name: "charge",
        type: "run",
        state: "completed",
        result: { id: "ch_saved" },
      },
    ];
    const run = testWorkflow(flow, undefined, { journal, now: T0 });
    expect(await run.drive()).toMatchObject({
      status: "completed",
      output: { shipped: "ch_saved" },
    });
    expect(ran.get("charge")).toBe(0);
    expect(ran.get("ship")).toBe(1);
  });

  test("SDK-158: advance moves fake time: a sleep ends at its time and not a millisecond before", async () => {
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.sleep("cool-off", "30m");
        await step.sleepUntil("deadline", new Date(Date.parse(T0) + 2 * HOUR));
        return "done";
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    await run.drive();
    expect(await run.advance(30 * MINUTE - 1)).toMatchObject({
      status: "waiting",
      now: at(30 * MINUTE - 1),
      waits: [{ kind: "sleep", step: "cool-off", until: at(30 * MINUTE) }],
    });
    expect(await run.advance(1)).toMatchObject({
      status: "waiting",
      waits: [{ kind: "sleep", step: "deadline", until: at(2 * HOUR) }],
    });
    // Without a duration, the clock moves to the next time the run waits for.
    expect(await run.advance()).toMatchObject({
      status: "completed",
      now: at(2 * HOUR),
      output: "done",
    });
  });

  test("SDK-158: an event wait that times out gives null, and its row says timed_out", async () => {
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const paid = await step.waitForEvent("paid", {
          event: "order.paid:ord_1",
          timeout: "1h",
        });
        return { paid };
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    expect(await run.drive()).toMatchObject({
      status: "waiting",
      waits: [
        {
          kind: "event",
          step: "paid",
          event: "order.paid:ord_1",
          timeoutAt: at(HOUR),
        },
      ],
    });
    expect(await run.advance("1h")).toMatchObject({
      status: "completed",
      output: { paid: null },
    });
    expect(run.journal()).toEqual([
      {
        name: "paid",
        type: "wait_for_event",
        state: "completed",
        result: null,
        timed_out: true,
      },
    ]);
  });

  test("SDK-158: sendEvent wakes the wait whose filter fits, and an event sent before its wait opens is kept for it", async () => {
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const paid = await step.waitForEvent("paid", { event: "order.paid" });
        const shipped = await step.waitForEvent("shipped", {
          event: "order.shipped",
          filter: {
            eq: [
              ["status", "shipped"],
              ["boxes", 2],
            ],
          },
        });
        return { paid, shipped };
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    // Sent before the run starts: kept, and taken when the wait opens.
    expect(
      await run.sendEvent({ event: "order.paid" }, { amount: 30 })
    ).toMatchObject({
      status: "waiting",
      waits: [
        {
          kind: "event",
          step: "shipped",
          event: "order.shipped",
          filter: {
            eq: [
              ["status", "shipped"],
              ["boxes", "2"],
            ],
          },
        },
      ],
    });
    // Does not fit the filter: the run still waits.
    expect(
      await run.sendEvent(
        { event: "order.shipped" },
        { status: "pending", boxes: 2 }
      )
    ).toMatchObject({ status: "waiting" });
    expect(
      await run.sendEvent(
        { event: "order.shipped" },
        { status: "shipped", boxes: 2 }
      )
    ).toMatchObject({
      status: "completed",
      output: {
        paid: { amount: 30 },
        shipped: { status: "shipped", boxes: 2 },
      },
    });
  });

  test("SDK-158: a failed try is tried again as time advances, by the default policy of 1 second doubling", async () => {
    let tries = 0;
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("flaky", () => {
          tries += 1;
          if (tries < 3) {
            throw new Error(`try ${tries} failed`);
          }
          return tries;
        })
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    expect(await run.drive()).toMatchObject({
      status: "queued",
      waits: [{ kind: "retry", step: "flaky", attempt: 2, at: at(SECOND) }],
    });
    expect(await run.advance("1s")).toMatchObject({
      status: "queued",
      waits: [{ kind: "retry", step: "flaky", attempt: 3, at: at(3 * SECOND) }],
    });
    expect(await run.advance("2s")).toMatchObject({
      status: "completed",
      output: 3,
    });
    expect(run.journal()).toMatchObject([
      { name: "flaky", state: "completed", attempt: 3, result: 3 },
    ]);
  });

  test("SDK-158: a step that fails every try ends the run dead_letter, and the retry policy of the workflow counts the tries", async () => {
    let tries = 0;
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("charge", () => {
          tries += 1;
          throw new Error("the card network is down");
        })
    );
    const run = testWorkflow(flow, undefined, {
      now: T0,
      retry: { maxAttempts: 2, backoff: "fixed", initialDelay: "10s" },
    });
    expect(await run.drive()).toMatchObject({
      status: "queued",
      waits: [
        { kind: "retry", step: "charge", attempt: 2, at: at(10 * SECOND) },
      ],
    });
    expect(await run.advance("10s")).toMatchObject({
      status: "dead_letter",
      reason: "job_error",
      error: { message: "the card network is down", step: "charge" },
      waits: [],
    });
    expect(tries).toBe(2);
  });

  test("SDK-158: a declared error with retry false runs once and ends the run failed with non_retryable", async () => {
    const CardDeclined = defineError("card_declined", {
      data: Schema.Struct({ code: Schema.String }),
      retry: false,
    });
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) =>
        step.run("charge", () => {
          ran.add("charge");
          throw new CardDeclined({ code: "fraud" }, "the card was declined");
        })
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    expect(await run.drive()).toMatchObject({
      status: "failed",
      reason: "non_retryable",
      error: {
        type: "card_declined",
        message: "the card was declined",
        data: { code: "fraud" },
        retry: false,
        step: "charge",
      },
    });
    expect(ran.get("charge")).toBe(1);
  });

  test("SDK-158: the schemas of a workflow hold in the test engine: a bad input ends the run before any step, a good one runs", async () => {
    const ran = new Counter();
    const charge = defineWorkflow(
      {
        slug: "charge",
        input: Schema.Struct({ orderId: Schema.String, total: Schema.Number }),
        output: Schema.Struct({ charged: Schema.Number }),
      },
      async (input, step) => {
        const charged = await step.run("charge", () => {
          ran.add("charge");
          return input.total;
        });
        return { charged };
      }
    );
    const bad = testWorkflow(
      charge,
      // @ts-expect-error: the input has the type of the input schema
      { orderId: "1", total: "21" },
      { now: T0 }
    );
    expect(await bad.drive()).toMatchObject({
      status: "dead_letter",
      reason: "job_error",
      error: {
        type: "strait.invalid_input",
        retry: false,
        undeclaredData: { field: "total" },
      },
    });
    expect(bad.journal()).toEqual([]);
    expect(ran.get("charge")).toBe(0);
    const good = testWorkflow(charge, { orderId: "1", total: 21 }, { now: T0 });
    expect(await good.drive()).toMatchObject({
      status: "completed",
      output: { charged: 21 },
    });
    expect(ran.get("charge")).toBe(1);
  });

  test("SDK-158: resolveInvoke ends a child run with its output, or with an error the code catches", async () => {
    const sendEmail = defineWorkflow(
      { slug: "send-email" },
      async (input: { to: string }) => ({ sent: input.to })
    );
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const receipt = await step.invoke("receipt", sendEmail, {
          to: "ada@example.com",
        });
        try {
          await step.invoke("reminder", sendEmail, { to: "bob@example.com" });
          return { receipt, reminder: "sent" };
        } catch (error) {
          return {
            receipt,
            reminder: error instanceof WorkflowError ? error.type : "unknown",
          };
        }
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    expect(await run.drive()).toMatchObject({
      status: "waiting",
      waits: [
        {
          kind: "invoke",
          step: "receipt",
          target: { kind: "workflow", slug: "send-email" },
          input: { to: "ada@example.com" },
        },
      ],
    });
    await run.resolveInvoke("receipt", sendEmail, {
      output: { sent: "ada@example.com" },
    });
    expect(
      await run.resolveInvoke("reminder", sendEmail, {
        error: { message: "the address bounced" },
      })
    ).toMatchObject({
      status: "completed",
      output: {
        receipt: { sent: "ada@example.com" },
        reminder: "strait.child_failed",
      },
    });
    expect(run.journal()).toMatchObject([
      {
        name: "receipt",
        type: "invoke",
        state: "completed",
        result: { sent: "ada@example.com" },
        child: { state: "completed" },
      },
      {
        name: "reminder",
        type: "invoke",
        state: "failed",
        error: { type: "strait.child_failed", message: "the address bounced" },
        child: { state: "failed" },
      },
    ]);
  });

  test("SDK-158: a crash after a save keeps the step: the next call goes on from the journal and does not run it again", async () => {
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const a = await step.run("a", () => {
          ran.add("a");
          return 1;
        });
        const b = await step.run("b", () => {
          ran.add("b");
          return 2;
        });
        return a + b;
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    run.crash({ step: "a" });
    expect(await run.drive()).toMatchObject({
      status: "completed",
      calls: 2,
      output: 3,
    });
    expect(ran.get("a")).toBe(1);
    expect(ran.get("b")).toBe(1);
  });

  test("SDK-158: a crash before the save loses the result: the call saved nothing, the next call waits by the policy and runs the step again", async () => {
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("a", () => {
          ran.add("a");
          return ran.get("a");
        })
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    run.crash({ step: "a", when: "before_save" });
    expect(await run.drive()).toMatchObject({
      status: "queued",
      calls: 1,
      waits: [{ kind: "call", at: at(SECOND) }],
    });
    expect(run.journal()).toEqual([]);
    expect(await run.advance()).toMatchObject({
      status: "completed",
      calls: 2,
      output: 2,
    });
    expect(ran.get("a")).toBe(2);
  });

  test("SDK-158: a run with defer steps ends with a cleanup run that runs the cleanups from the last registered", async () => {
    const order: string[] = [];
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.defer("release-stock", () => {
          order.push("release-stock");
        });
        await step.defer("refund", () => {
          order.push("refund");
        });
        await step.run("charge", () => 1);
        return "done";
      }
    );
    const run = testWorkflow(flow, undefined, { now: T0 });
    const outcome = await run.drive();
    expect(outcome).toMatchObject({ status: "completed", output: "done" });
    expect(outcome.cleanup).toMatchObject({ status: "completed" });
    expect(order).toEqual(["refund", "release-stock"]);
  });

  test("SDK-158: a check the run cannot follow fails with a stable code and a message that names the waits", async () => {
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.sleep("nap", "1h");
        return 1;
      }
    );
    const other = defineWorkflow({ slug: "other" }, async () => 1);
    const run = testWorkflow(flow, undefined, { now: T0 });
    await run.drive();
    const error = await rejection(
      run.resolveInvoke("email", other, { output: 1 })
    );
    expect(codeOf(error)).toBe("strait.test_no_wait");
    expect(String(error)).toContain('"email"');
    expect(String(error)).toContain("waiting");
    expect(String(error)).toContain("nap");
    // The handle still works after a failed check.
    expect(await run.advance("1h")).toMatchObject({ status: "completed" });

    expect(codeOf(await rejection(run.advance("soon" as never)))).toBe(
      "strait.test_invalid_option"
    );
    expect(
      codeOf(thrown(() => testWorkflow(flow, undefined, { now: "not a time" })))
    ).toBe("strait.test_invalid_option");
    expect(
      codeOf(thrown(() => testWorkflow(flow, { at: 1n } as unknown)))
    ).toBe("strait.test_not_json");
    expect(
      codeOf(
        thrown(() =>
          testWorkflow(flow, undefined, {
            journal: [{ name: "a", type: "run" } as unknown as JournalRow],
          })
        )
      )
    ).toBe("strait.test_invalid_journal");
    expect(
      codeOf(
        thrown(() =>
          (testWorkflow as (workflow: unknown) => unknown)({ name: "flow" })
        )
      )
    ).toBe("strait.test_not_a_workflow");
    expect(codeOf(thrown(() => run.replaceCode(other)))).toBe(
      "strait.test_not_a_workflow"
    );
  });

  test("SDK-158: the types refuse a missing input, an input of the wrong type, and a job in place of a workflow", () => {
    const typed = defineWorkflow(
      { slug: "typed" },
      async (input: { orderId: string }) => ({ id: input.orderId })
    );
    const job = defineJob(
      { slug: "job", input: Schema.Struct({ to: Schema.String }) },
      async (input) => input.to
    );
    const misuse = () => {
      // @ts-expect-error: the workflow takes an input, so the options must carry it
      testWorkflow(typed);
      // @ts-expect-error: the input has the type of the workflow
      testWorkflow(typed, { orderId: 1 });
      // @ts-expect-error: a job is not a workflow: test it with testJob
      testWorkflow(job);
      // @ts-expect-error: the input of a job is checked by its schema type
      testJob(job, { to: 1 });
    };
    const output = (outcome: TestOutcome<{ id: string }>): string | undefined =>
      outcome.output?.id;
    expect(typeof misuse).toBe("function");
    expect(
      output({
        status: "completed",
        calls: 1,
        now: T0,
        waits: [],
        output: { id: "1" },
      })
    ).toBe("1");
  });

  test("SDK-158: testJob runs one attempt of a job offline and records what it asked of Strait", async () => {
    const charge = defineJob(
      {
        slug: "charge-order",
        input: Schema.Struct({ orderId: Schema.String }),
      },
      async (input, ctx) => {
        ctx.log.info(`charging ${input.orderId}`);
        await ctx.progress(50, "charging");
        await ctx.checkpoint({ charged: false });
        return { charged: input.orderId, attempt: ctx.attempt };
      }
    );
    const result = await testJob(charge, { orderId: "ord_1" }, { attempt: 2 });
    expect(result).toMatchObject({
      status: "completed",
      output: { charged: "ord_1", attempt: 2 },
    });
    expect(result.calls.length).toBeGreaterThan(0);

    const Declined = defineError("card_declined", { retry: false });
    const refuse = defineJob(
      { slug: "refuse", input: Schema.Struct({ orderId: Schema.String }) },
      () => Promise.reject(new Declined("the card was declined"))
    );
    expect(await testJob(refuse, { orderId: "ord_1" })).toMatchObject({
      status: "failed",
      error: {
        message: "the card was declined",
        type: "card_declined",
        retry: false,
        retryable: false,
      },
    });
  });
});

interface Entry {
  readonly branch?: string;
  readonly counter?: number;
  readonly name: string;
  readonly type: string;
}

/** One step of a replay vector, as code that counts the functions it runs. */
const stepOf = async (
  step: Step,
  entry: Entry,
  ran: Counter
): Promise<void> => {
  switch (entry.type) {
    case "run":
      await step.run(entry.name, () => {
        ran.add(entry.name);
        return 1;
      });
      return;
    case "sleep":
      await step.sleep(entry.name, "1h");
      return;
    case "race":
      await step.race(entry.name, { eu: () => 1 });
      return;
    default:
      throw new Error(`no step for the type ${entry.type}`);
  }
};

/** The code of a replay vector: entries with a branch are the branches of one race, named by the first part. */
const replayCode = (code: readonly Entry[], ran: Counter) =>
  defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
    const plain: Entry[] = [];
    const byLabel = new Map<string, Entry[]>();
    let group = "";
    for (const entry of code) {
      if (entry.branch === undefined) {
        plain.push(entry);
        continue;
      }
      const [name, , label] = entry.branch.split(":") as [
        string,
        string,
        string,
      ];
      group = name;
      byLabel.set(label, [...(byLabel.get(label) ?? []), entry]);
    }
    if (group !== "") {
      const branches = Object.fromEntries(
        [...byLabel].map(([label, entries]) => [
          label,
          async (branch: Step) => {
            for (const entry of entries) {
              // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
              await stepOf(branch, entry, ran);
            }
            return 1;
          },
        ])
      );
      await step.race(group, branches);
    }
    for (const entry of plain) {
      // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
      await stepOf(step, entry, ran);
    }
    return 1;
  });

/** The run steps of the code that the journal does not have: what must run on replay. */
const newRuns = (vector: (typeof replayFile.cases)[number]): number =>
  (vector.code as readonly Entry[]).filter(
    (entry) =>
      entry.type === "run" &&
      entry.branch === undefined &&
      !(vector.journal as readonly JournalRow[]).some(
        (row) =>
          row.branch === undefined &&
          row.name === entry.name &&
          (row.counter ?? 0) === (entry.counter ?? 0)
      )
  ).length;

describe("WFL-233: the test engine follows the replay and mismatch rules of the server", () => {
  for (const vector of replayFile.cases) {
    test(`WFL-233: ${vector.name}`, async () => {
      const ran = new Counter();
      const run = testWorkflow(replayCode(vector.code, ran), undefined, {
        journal: vector.journal as readonly JournalRow[],
        now: T0,
      });
      const outcome = await run.drive();
      const total = [...new Set(vector.code.map((entry) => entry.name))]
        .map((name) => ran.get(name))
        .reduce((sum, count) => sum + count, 0);
      switch (vector.want) {
        case "new_work":
          expect(outcome).toMatchObject({ status: "completed", output: 1 });
          expect(total).toBe(newRuns(vector));
          break;
        case "end":
          expect(outcome).toMatchObject({
            status: "completed",
            calls: 1,
            output: 1,
          });
          expect(total).toBe(0);
          break;
        case "blocked":
          expect(outcome).toMatchObject({ status: "waiting", calls: 1 });
          expect(total).toBe(0);
          break;
        case "code_changed":
          expect(outcome).toMatchObject({
            status: "dead_letter",
            reason: "code_changed",
            calls: 1,
          });
          expect(outcome.cleanup).toBeUndefined();
          expect(total).toBe(0);
          expect(run.journal()).toEqual(
            vector.journal as readonly JournalRow[]
          );
          break;
        default:
          throw new Error(`unknown want ${vector.want}`);
      }
    });
  }

  test("WFL-233: code deployed with a renamed step ends the run dead_letter with code_changed, and no cleanup runs", async () => {
    const cleaned = new Counter();
    const before = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.defer("release", () => {
          cleaned.add("release");
        });
        await step.run("charge", () => 1);
        await step.sleep("nap", "1h");
        return step.run("ship", () => 2);
      }
    );
    const after = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.defer("release", () => {
          cleaned.add("release");
        });
        await step.run("charge-card", () => 1);
        await step.sleep("nap", "1h");
        return step.run("ship", () => 2);
      }
    );
    const run = testWorkflow(before, undefined, { now: T0 });
    expect(await run.drive()).toMatchObject({ status: "waiting" });
    run.replaceCode(after);
    const outcome = await run.advance("1h");
    expect(outcome).toMatchObject({
      status: "dead_letter",
      reason: "code_changed",
      waits: [],
    });
    expect(outcome.cleanup).toBeUndefined();
    expect(cleaned.get("release")).toBe(0);
  });

  test("WFL-233: a fix that keeps the names and types of the steps replays the saved results and goes on", async () => {
    const ran = new Counter();
    const before = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const charge = await step.run("charge", () => ({ id: "ch_1" }));
        await step.sleep("nap", "1h");
        return step.run("ship", () => ({ shipped: charge.id, fixed: false }));
      }
    );
    const after = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const charge = await step.run("charge", () => {
          ran.add("charge");
          return { id: "ch_2" };
        });
        await step.sleep("nap", "1h");
        return step.run("ship", () => ({ shipped: charge.id, fixed: true }));
      }
    );
    const run = testWorkflow(before, undefined, { now: T0 });
    await run.drive();
    run.replaceCode(after);
    expect(await run.advance("1h")).toMatchObject({
      status: "completed",
      output: { shipped: "ch_1", fixed: true },
    });
    expect(ran.get("charge")).toBe(0);
  });

  test("WFL-233: a step of another type under a saved name ends the run with code_changed", async () => {
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.sleep("charge", "1m");
        return 1;
      }
    );
    const run = testWorkflow(flow, undefined, {
      journal: [{ name: "charge", type: "run", state: "completed", result: 1 }],
      now: T0,
    });
    expect(await run.drive()).toMatchObject({
      status: "dead_letter",
      reason: "code_changed",
    });
  });
});
