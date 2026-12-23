/**
 * The Promise API and the Effect API are one engine (SDK-109 to SDK-115, WFL-230): the same workflow written in both,
 * run over the same calls against the same Strait, sends the same saves, leaves the same journal rows, ends each call
 * with the same outcome, and gives its code the same values and the same errors.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Option, Schema } from "effect";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import {
  defineError,
  defineWorkflow,
  WorkflowError,
} from "../../src/workflow/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { syncDigest } from "../support/digest";
import type { AnyWorkflow } from "../workflow/drive";
import { baseCall, Drive } from "../workflow/drive";
import type { Flavor, Op, Ran } from "../workflow/interpret";
import { flowIn } from "../workflow/interpret";

/** A wait that Strait resolves before the next call: by name, with the fields of its row. */
interface Resolve {
  readonly fields?: Partial<Wire.Row>;
  readonly name: string;
}

interface Plan {
  /** Before call n + 1, the waits of `between[n]` resolve. The run has one call more than `between` has entries. */
  readonly between?: readonly (readonly Resolve[])[];
  readonly call?: Partial<Wire.Call>;
  readonly journal?: readonly Wire.Row[];
  readonly script?: StraitScript;
}

/** What one flavor did over the calls of a run. */
interface Trace {
  readonly outcomes: readonly Wire.Outcome[];
  readonly ran: readonly string[];
  readonly rows: readonly Wire.Row[];
  readonly saves: readonly unknown[];
}

/** A save request without `took_ms`, the one field that depends on the clock. */
const withoutTook = (body: string): unknown => {
  const request = JSON.parse(body) as { steps?: Record<string, unknown>[] };
  return {
    ...request,
    steps: (request.steps ?? []).map(
      ({ took_ms: _took, ...step }: Record<string, unknown>) => step
    ),
  };
};

/** Runs the calls of a plan against a new Strait and records what happened. */
const runCalls = async (
  workflow: AnyWorkflow,
  plan: Plan,
  ran: Ran
): Promise<Trace> => {
  const drive = new Drive({
    digest: syncDigest,
    ...(plan.call === undefined ? {} : { call: plan.call }),
    ...(plan.script === undefined ? {} : { script: plan.script }),
    ...(plan.journal === undefined ? {} : { journal: plan.journal }),
  });
  const between = plan.between ?? [];
  for (let call = 0; call <= between.length; call += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: the calls of a run come one after the other
    await drive.call(workflow);
    for (const resolve of between[call] ?? []) {
      expect(drive.strait.resolveWait(resolve.name, resolve.fields)).toBe(true);
    }
  }
  return {
    outcomes: drive.outcomes,
    saves: drive.strait.saves.map(withoutTook),
    rows: drive.strait.journal(),
    ran: [...ran].sort(),
  };
};

/** Runs the code of a flow in both flavors and checks that they did the same. Returns the trace of one. */
const expectParity = async (
  code: readonly Op[],
  plan: Plan = {}
): Promise<Trace> => {
  const traces: Record<Flavor, Trace | undefined> = {
    promise: undefined,
    effect: undefined,
  };
  for (const flavor of ["promise", "effect"] as const) {
    const ran: Ran = [];
    // biome-ignore lint/performance/noAwaitInLoops: one flavor after the other, each against its own Strait
    traces[flavor] = await runCalls(flowIn(flavor, code, ran), plan, ran);
  }
  expect(traces.effect).toEqual(traces.promise as Trace);
  return traces.promise as Trace;
};

const outcomesOf = (trace: Trace) =>
  trace.outcomes.map((outcome) => outcome.outcome);

describe("SDK-109: Parity for step.run", () => {
  test("SDK-109: Parity for step.run: results, a try again in the same call and a saved result give the same journal and outcome", async () => {
    const trace = await expectParity(
      [
        { op: "run", name: "charge", result: { charge_id: "ch_1" } },
        {
          op: "run",
          name: "flaky",
          error: { message: "busy" },
          fail_tries: 1,
          result: "ok",
        },
        { op: "run", name: "receipt", result: [1, "two", null] },
      ],
      { script: { tries: { flaky: 3 } } }
    );
    expect(outcomesOf(trace)).toEqual(["completed"]);
    expect(trace.outcomes[0]?.output).toEqual([1, "two", null]);
  });

  test("SDK-109: Parity for step.run: an error that leaves the function fails the run with the same error and step", async () => {
    const trace = await expectParity(
      [
        {
          op: "run",
          name: "charge",
          error: { type: "card_declined", message: "declined", retry: false },
        },
      ],
      { script: { tries: { charge: 5 } } }
    );
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: { type: "card_declined", message: "declined", retry: false },
    });
  });

  test("SDK-109: Parity for step.run: a try that must wait ends the call waiting, and a call before its delay passes waits again", async () => {
    const trace = await expectParity(
      [
        {
          op: "run",
          name: "charge",
          error: { message: "busy" },
          fail_tries: 1,
          result: "ok",
        },
      ],
      {
        script: { tries: { charge: 3 }, retry_in_ms: { charge: 60_000 } },
        between: [[]],
      }
    );
    expect(outcomesOf(trace)).toEqual(["waiting", "waiting"]);
    expect(trace.rows[0]).toMatchObject({
      state: "running",
      attempt: 1,
      retry_in_ms: 60_000,
    });
  });
});

describe("SDK-110: Parity for sleep and sleepUntil", () => {
  test("SDK-110: Parity for sleep and sleepUntil: the waits open, block the call, and the run goes on once they resolve", async () => {
    const trace = await expectParity(
      [
        { op: "run", name: "a", result: 1 },
        { op: "sleep", name: "nap", ms: 3_600_000 },
        {
          op: "sleep_until",
          name: "later",
          until: "2027-01-01T00:00:00.000Z",
        },
        { op: "sleep", name: "zero", ms: 0 },
        { op: "return", value: "woke" },
      ],
      {
        script: { open: { zero: { state: "completed" } } },
        between: [[{ name: "nap" }], [{ name: "later" }]],
      }
    );
    expect(outcomesOf(trace)).toEqual(["waiting", "waiting", "completed"]);
    expect(trace.outcomes[2]?.output).toBe("woke");
  });
});

describe("SDK-111: Parity for waitForEvent", () => {
  test("SDK-111: Parity for waitForEvent: the payload of an event and a timeout give the same rows and values", async () => {
    const trace = await expectParity(
      [
        {
          op: "event",
          name: "paid",
          event: "order.paid:ord_1",
          timeout_ms: 60_000,
        },
        {
          op: "event",
          name: "shipped",
          event: "order.shipped:ord_1",
          timeout_ms: 1000,
        },
        {
          op: "event",
          name: "rated",
          event: "order.rated:ord_1",
          timeout_ms: 1000,
        },
      ],
      {
        script: {
          open: { paid: { state: "completed", result: { amount: 5 } } },
        },
        between: [
          [{ name: "shipped", fields: { result: { tracking: "t1" } } }],
          [{ name: "rated", fields: { timed_out: true } }],
        ],
      }
    );
    expect(outcomesOf(trace)).toEqual(["waiting", "waiting", "completed"]);
    // A timeout is null in the Promise API and Option.none in the Effect API, which the flow reads as null.
    expect(trace.outcomes[2]?.output ?? null).toBeNull();
  });
});

describe("SDK-112: Parity for invoke", () => {
  test("SDK-112: Parity for invoke: the wait names its target and input, and the output of the child is the value", async () => {
    const trace = await expectParity(
      [
        {
          op: "invoke",
          name: "child",
          kind: "job",
          slug: "send-email",
          input: { to: "a@example.com" },
        },
      ],
      {
        between: [
          [
            {
              name: "child",
              fields: {
                result: { sent: true },
                child: { run_id: "run_child", state: "completed" },
              },
            },
          ],
        ],
      }
    );
    expect(outcomesOf(trace)).toEqual(["waiting", "completed"]);
    expect(trace.outcomes[1]?.output).toEqual({ sent: true });
  });

  test("SDK-112: Parity for invoke: a child that failed fails the step with the same error in both", async () => {
    const trace = await expectParity(
      [
        {
          op: "invoke",
          name: "child",
          kind: "workflow",
          slug: "refund",
          input: null,
        },
      ],
      {
        script: {
          open: {
            child: {
              state: "failed",
              error: {
                type: "strait.child_failed",
                message: "the child failed",
              },
              child: { run_id: "run_child", state: "failed" },
            },
          },
        },
      }
    );
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: { type: "strait.child_failed" },
    });
  });
});

describe("SDK-114: Parity for patched, select, all, race, defer", () => {
  test("SDK-114: Parity for patched: a new run saves the marker and takes the new way; an old run takes the old way", async () => {
    const code: readonly Op[] = [
      {
        op: "patched",
        id: "v2",
        // biome-ignore lint/suspicious/noThenProperty: flows.json names the ways of a patched op then and else
        then: [{ op: "run", name: "new", result: 1 }],
        else: [{ op: "run", name: "old", result: 0 }],
      },
    ];
    expect((await expectParity(code)).outcomes[0]?.output).toBe(1);
    const old = await expectParity(code, {
      journal: [{ name: "old", type: "run", state: "completed", result: 0 }],
    });
    expect(old.outcomes[0]?.output).toBe(0);
  });

  test("SDK-114: Parity for select: one row for all its waits, and the label and value of the wait that decided", async () => {
    const trace = await expectParity(
      [
        {
          op: "select",
          name: "pick",
          waits: {
            approved: { event: "approved:ord_1" },
            timeout: { ms: 86_400_000 },
          },
        },
      ],
      {
        between: [
          [
            {
              name: "pick",
              fields: { decided_by: "approved", result: { by: "ana" } },
            },
          ],
        ],
      }
    );
    expect(trace.outcomes[1]?.output).toEqual({
      label: "approved",
      value: { by: "ana" },
    });
  });

  test("SDK-114: Parity for all: with and without failFast, the same branch rows, values and errors", async () => {
    const settled = await expectParity([
      {
        op: "all",
        name: "pages",
        branches: [
          [{ op: "run", name: "fetch", result: 1 }],
          [
            {
              op: "run",
              name: "fetch",
              error: { type: "gone", message: "404", retry: false },
            },
          ],
        ],
      },
    ]);
    expect(settled.outcomes[0]?.output).toEqual([{ ok: 1 }, { error: "gone" }]);
    const failFast = await expectParity([
      {
        op: "all",
        name: "pages",
        fail_fast: true,
        branches: [
          [{ op: "sleep", name: "nap", ms: 3_600_000 }],
          [
            {
              op: "run",
              name: "fetch",
              error: { type: "gone", message: "404", retry: false },
            },
          ],
        ],
      },
    ]);
    expect(failFast.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: { type: "gone" },
    });
  });

  test("SDK-114: Parity for race: the first branch that ends decides, and the waits of the others are closed", async () => {
    const trace = await expectParity([
      {
        op: "race",
        name: "fastest",
        labels: ["eu", "us"],
        branches: [
          [{ op: "run", name: "call", sleep_ms: 50, result: 7 }],
          [{ op: "sleep", name: "nap", ms: 3_600_000 }],
        ],
      },
    ]);
    expect(trace.outcomes[0]?.output).toEqual({ label: "eu", value: 7 });
  });

  test("SDK-114: Parity for defer: the markers are saved in order, and a cleanup call runs them from the highest order down", async () => {
    const code: readonly Op[] = [
      { op: "defer", name: "release" },
      { op: "defer", name: "refund", fails: true },
      { op: "run", name: "charge", result: 1 },
    ];
    const run = await expectParity(code);
    expect(run.rows.filter((row) => row.type === "defer")).toHaveLength(2);
    const cleanup = await expectParity(code, {
      call: {
        run_id: "run_01h455vb4pex5vsknk084sn03c",
        cleanup: {
          run_id: baseCall.run_id,
          journal: run.rows,
          steps: run.rows.length,
        },
      },
    });
    expect(cleanup.ran).toEqual(["cleanup:refund", "cleanup:release"]);
  });
});

// SDK-115: declared errors.

const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ code: Schema.String }),
  retry: false,
});

/** What the code saw of an error it caught. */
const sawOf = (error: WorkflowError) => ({
  tag: (error as { readonly _tag?: string })._tag ?? null,
  type: error.type ?? null,
  message: error.message,
  data: error.data ?? null,
  retry: error.retry ?? null,
  step: error.step ?? null,
  isClass: error instanceof CardDeclined,
  isWorkflowError: error instanceof WorkflowError,
});

const refund = defineWorkflow(
  { slug: "refund", errors: [CardDeclined] },
  async (_input: unknown) => null
);

/** Runs one workflow per flavor over the same plan and checks the traces are the same. */
const expectSame = async (
  promise: AnyWorkflow,
  effect: AnyWorkflow,
  plan: Plan = {}
): Promise<Trace> => {
  const promiseTrace = await runCalls(promise, plan, []);
  const effectTrace = await runCalls(effect, plan, []);
  expect(effectTrace).toEqual(promiseTrace);
  return promiseTrace;
};

describe("SDK-115: Typed errors surface typed in Effect and as thrown classes in async", () => {
  test("SDK-115: a declared error of a step is its class in both: instanceof in async, catchTag in Effect, with the same tag and fields", async () => {
    const promise = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) => {
        try {
          await step.run("charge", () => {
            throw new CardDeclined({ code: "fraud" });
          });
          return "charged";
        } catch (error) {
          if (error instanceof CardDeclined) {
            return sawOf(error);
          }
          throw error;
        }
      }
    );
    const effect = defineEffectWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      (_input: unknown, step) =>
        step
          .run("charge", Effect.fail(new CardDeclined({ code: "fraud" })))
          .pipe(
            Effect.as<unknown>("charged"),
            Effect.catchTag("card_declined", (error) =>
              Effect.succeed(sawOf(error))
            )
          )
    );
    const trace = await expectSame(promise, effect);
    expect(trace.outcomes[0]?.output).toMatchObject({
      tag: "card_declined",
      type: "card_declined",
      data: { code: "fraud" },
      retry: false,
      isClass: true,
      isWorkflowError: true,
    });
    expect(trace.rows[0]?.error).toMatchObject({
      type: "card_declined",
      data: { code: "fraud" },
      retry: false,
    });
  });

  test("SDK-115: a declared error that leaves the function fails the run with the same type, data and step in both", async () => {
    const promise = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) => {
        await step.run("score", () => 0.95);
        throw new CardDeclined({ code: "fraud" });
      }
    );
    const effect = defineEffectWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      (_input: unknown, step) =>
        step
          .run("score", Effect.succeed(0.95))
          .pipe(
            Effect.andThen(Effect.fail(new CardDeclined({ code: "fraud" })))
          )
    );
    const trace = await expectSame(promise, effect);
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: { type: "card_declined", data: { code: "fraud" }, retry: false },
    });
  });

  test("SDK-115: a declared error of a child is the class of the child's errors in both, through invoke", async () => {
    const failedChild: StraitScript = {
      open: {
        pay: {
          state: "failed",
          error: {
            type: "card_declined",
            message: "declined",
            data: { code: "stolen" },
            retry: false,
          },
          child: { run_id: "run_child", state: "failed" },
        },
      },
    };
    const promise = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        try {
          return await step.invoke("pay", refund, null);
        } catch (error) {
          if (error instanceof CardDeclined) {
            return sawOf(error);
          }
          throw error;
        }
      }
    );
    const effect = defineEffectWorkflow(
      { slug: "flow" },
      (_input: unknown, step) =>
        step
          .invoke("pay", refund, null)
          .pipe(
            Effect.catchTag("card_declined", (error) =>
              Effect.succeed(sawOf(error))
            )
          )
    );
    const trace = await expectSame(promise, effect, { script: failedChild });
    expect(trace.outcomes[0]?.output).toMatchObject({
      tag: "card_declined",
      data: { code: "stolen" },
      isClass: true,
    });
  });

  test("SDK-115: an error that is not declared is a WorkflowError with its type in both, and Option.none is null", async () => {
    const promise = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const event = await step.waitForEvent("late", {
          event: "late:1",
          timeout: 1000,
        });
        try {
          await step.run("charge", () => {
            throw new WorkflowError("declined", {
              type: "card_declined",
              data: { code: "fraud" },
              retry: false,
            });
          });
          return null;
        } catch (error) {
          return {
            event,
            saw: error instanceof WorkflowError ? sawOf(error) : null,
          };
        }
      }
    );
    const effect = defineEffectWorkflow(
      { slug: "flow" },
      (_input: unknown, step) =>
        Effect.gen(function* () {
          const event = yield* step.waitForEvent("late", {
            event: "late:1",
            timeout: 1000,
          });
          return yield* step
            .run(
              "charge",
              Effect.fail(
                new WorkflowError("declined", {
                  type: "card_declined",
                  data: { code: "fraud" },
                  retry: false,
                })
              )
            )
            .pipe(
              Effect.as<unknown>(null),
              Effect.catch((error) =>
                Effect.succeed({
                  event: Option.getOrNull(event),
                  saw: sawOf(error),
                })
              )
            );
        })
    );
    const trace = await expectSame(promise, effect, {
      script: { open: { late: { state: "completed", timed_out: true } } },
    });
    expect(trace.outcomes[0]?.output).toMatchObject({
      event: null,
      saw: { tag: "WorkflowError", type: "card_declined", isClass: false },
    });
  });
});

describe("WFL-230: The same workflow written with async/await and with the Effect API", () => {
  test("WFL-230: every kind of step over five calls: the same call sequence and the same journal rows", async () => {
    const trace = await expectParity(
      [
        { op: "run", name: "charge", result: { charge_id: "ch_1" } },
        {
          op: "patched",
          id: "v2",
          // biome-ignore lint/suspicious/noThenProperty: flows.json names the ways of a patched op then and else
          then: [{ op: "run", name: "new", result: 1 }],
          else: [{ op: "run", name: "old", result: 0 }],
        },
        { op: "defer", name: "refund" },
        {
          op: "all",
          name: "notify",
          branches: [
            [{ op: "run", name: "mail", result: "m" }],
            [{ op: "run", name: "chat", result: "c" }],
          ],
        },
        {
          op: "event",
          name: "shipped",
          event: "order.shipped:ord_1",
          timeout_ms: 604_800_000,
        },
        {
          op: "race",
          name: "fastest",
          labels: ["eu", "us"],
          branches: [
            [{ op: "run", name: "call", sleep_ms: 50, result: 7 }],
            [{ op: "sleep", name: "nap", ms: 3_600_000 }],
          ],
        },
        {
          op: "select",
          name: "pick",
          waits: {
            approved: { event: "approved:ord_1" },
            timeout: { ms: 86_400_000 },
          },
        },
        {
          op: "invoke",
          name: "child",
          kind: "job",
          slug: "send-email",
          input: { to: "a@example.com" },
        },
        { op: "sleep", name: "cool", ms: 1000 },
        { op: "return", value: { ok: true } },
      ],
      {
        between: [
          [{ name: "shipped", fields: { result: { tracking: "t1" } } }],
          [
            {
              name: "pick",
              fields: { decided_by: "approved", result: { by: "ana" } },
            },
          ],
          [
            {
              name: "child",
              fields: {
                result: { sent: true },
                child: { run_id: "run_child", state: "completed" },
              },
            },
          ],
          [{ name: "cool" }],
        ],
      }
    );
    expect(outcomesOf(trace)).toEqual([
      "waiting",
      "waiting",
      "waiting",
      "waiting",
      "completed",
    ]);
    expect(trace.outcomes[4]?.output).toEqual({ ok: true });
    // An all that every branch passed has no row of its own; its branches have theirs.
    expect(trace.rows.map((row) => `${row.branch ?? ""}/${row.name}`)).toEqual([
      "/charge",
      "/v2",
      "/new",
      "/refund",
      "notify:0:0/mail",
      "notify:0:1/chat",
      "/shipped",
      "fastest:0:us/nap",
      "fastest:0:eu/call",
      "/fastest",
      "/pick",
      "/child",
      "/cool",
    ]);
  });
});

// Schemas: every slot takes an Effect Schema as it is, the same in both flavors.

const Order = Schema.Struct({
  orderId: Schema.String,
  total: Schema.NumberFromString,
});
const Receipt = Schema.Struct({ charged: Schema.NumberFromString });
const Paid = Schema.Struct({ amount: Schema.NumberFromString });

/** The same charge in both flavors: an input and an output schema, and a step schema. */
const chargeIn = (output: typeof Receipt | typeof Order = Receipt) => ({
  promise: defineWorkflow(
    { slug: "charge", input: Order, output: output as typeof Receipt },
    async (order, step) => {
      const fee = await step.run("fee", () => ({ amount: 1 }), {
        schema: Paid,
      });
      return { charged: order.total + fee.amount };
    }
  ),
  effect: defineEffectWorkflow(
    { slug: "charge", input: Order, output: output as typeof Receipt },
    (order, step) =>
      Effect.gen(function* () {
        const fee = yield* step.run("fee", Effect.succeed({ amount: 1 }), {
          schema: Paid,
        });
        return { charged: order.total + fee.amount };
      })
  ),
});

describe("WFL-230: input and output schemas in both flavors", () => {
  test("WFL-230: an input that fits is decoded, a step result is saved encoded, and the output is encoded, the same in both", async () => {
    const { promise, effect } = chargeIn();
    const trace = await expectSame(promise, effect, {
      call: { input: { orderId: "ord_1", total: "41" } },
    });
    expect(trace.rows[0]?.result).toEqual({ amount: "1" });
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "completed",
      output: { charged: "42" },
    });
  });

  test("WFL-230: an input that does not fit ends the run with strait.invalid_input before any step, the same in both", async () => {
    const { promise, effect } = chargeIn();
    const trace = await expectSame(promise, effect, {
      call: { input: { orderId: "ord_1" } },
    });
    expect(trace.saves).toEqual([]);
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: {
        type: "strait.invalid_input",
        retry: false,
        data: { field: "total" },
      },
    });
  });

  test("WFL-230: an output that does not fit ends the run with strait.invalid_output, the same in both", async () => {
    const { promise, effect } = chargeIn(Order);
    const trace = await expectSame(promise, effect, {
      call: { input: { orderId: "ord_1", total: "41" } },
    });
    expect(trace.outcomes[0]).toMatchObject({
      outcome: "failed",
      error: { type: "strait.invalid_output", retry: false },
    });
  });

  test("SDK-111: Parity for waitForEvent: an Effect Schema decodes the payload the same way in both", async () => {
    const promise = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const paid = await step.waitForEvent("paid", {
          event: "order.paid:ord_1",
          schema: Paid,
        });
        return paid?.amount ?? null;
      }
    );
    const effect = defineEffectWorkflow(
      { slug: "flow" },
      (_input: unknown, step) =>
        step
          .waitForEvent("paid", { event: "order.paid:ord_1", schema: Paid })
          .pipe(Effect.map((paid) => Option.getOrNull(paid)?.amount ?? null))
    );
    const trace = await expectSame(promise, effect, {
      between: [[{ name: "paid", fields: { result: { amount: "5" } } }]],
    });
    expect(trace.outcomes[1]).toMatchObject({
      outcome: "completed",
      output: 5,
    });
  });
});
