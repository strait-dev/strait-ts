import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Schema } from "effect";
import { z } from "zod";
import flowsFile from "../../contracts/protocol/workflow/v1/testdata/vectors/flows.json";
import { defineJob } from "../../src/job/define";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import type { StandardSchema } from "../../src/workflow/index";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { Counter } from "./counter";
import { baseCall, Drive } from "./drive";
import type { Op, Ran } from "./interpret";
import { flowIn, keyOfRef } from "./interpret";

interface Ref {
  readonly branch?: string;
  readonly counter?: number;
  readonly name: string;
}

interface Want {
  readonly blocked?: readonly Ref[];
  readonly error?: { readonly type?: string; readonly message?: string };
  readonly met?: number;
  readonly outcome: string;
  readonly output?: unknown;
  readonly ran?: readonly string[];
  readonly requests?: number;
  readonly result_refs?: readonly string[];
  readonly rows?: readonly Record<string, unknown>[];
  readonly saves?: readonly unknown[];
  readonly step?: Ref;
  readonly uploads?: number;
}

interface FlowCase {
  readonly call?: Partial<Wire.Call>;
  readonly code: readonly Op[];
  readonly name: string;
  readonly strait?: StraitScript;
  readonly want: Want;
}

const cases = flowsFile.cases as unknown as readonly FlowCase[];

/** A save request without `took_ms`, which no vector names. */
const withoutTook = (body: string): unknown => {
  const request = JSON.parse(body) as {
    steps?: Record<string, unknown>[];
  };
  return {
    ...request,
    ...(request.steps === undefined
      ? {}
      : {
          steps: request.steps.map(
            ({ took_ms: _took, ...step }: Record<string, unknown>) => step
          ),
        }),
  };
};

/** A row with the fields a vector compares: of an error only its type. */
const normalize = (row: Record<string, unknown>): string => {
  const error = row.error as { type?: string } | undefined;
  const fields: Record<string, unknown> = {
    name: row.name,
    type: row.type,
    state: row.state,
    ...(row.branch === undefined || row.branch === ""
      ? {}
      : { branch: row.branch }),
    ...(row.counter === undefined || row.counter === 0
      ? {}
      : { counter: row.counter }),
    ...(row.result === undefined ? {} : { result: row.result }),
    ...(error === undefined ? {} : { error: { type: error.type } }),
    ...(row.decided_by === undefined ? {} : { decided_by: row.decided_by }),
  };
  return JSON.stringify(fields, Object.keys(fields).sort());
};

/** Checks what the case names, and only that. */
const check = async (
  flow: FlowCase,
  drive: Drive,
  outcome: Wire.Outcome,
  ran: Ran
): Promise<void> => {
  const { want } = flow;
  expect(outcome.outcome).toBe(want.outcome as Wire.Outcome["outcome"]);
  if (want.met !== undefined) {
    expect(outcome.met).toBe(want.met);
  }
  if ("output" in want) {
    expect(outcome.output ?? null).toEqual(want.output ?? null);
  }
  if (want.blocked !== undefined) {
    const keys = await Promise.all(want.blocked.map(keyOfRef));
    expect(outcome.blocked).toEqual([...keys].sort());
  }
  if (want.error !== undefined) {
    expect(outcome.error?.type).toBe(want.error.type);
    if (want.error.message !== undefined) {
      expect(outcome.error?.message).toBe(want.error.message);
    }
  }
  if (want.step !== undefined) {
    expect(outcome.step).toBe(await keyOfRef(want.step));
  }
  if (want.ran !== undefined) {
    expect([...ran].sort()).toEqual([...want.ran].sort());
  }
  const { strait } = drive;
  if (want.saves !== undefined) {
    expect(strait.saves.map(withoutTook)).toEqual([...want.saves]);
  }
  if (want.requests !== undefined) {
    expect(strait.requests).toHaveLength(want.requests);
    for (const request of strait.requests) {
      expect(request).toBe(strait.requests[0] as string);
    }
  }
  if (want.rows !== undefined) {
    const got = strait
      .journal()
      .map((row) => normalize(row as Record<string, unknown>))
      .sort();
    expect(got).toEqual(want.rows.map(normalize).sort());
  }
  if (want.uploads !== undefined) {
    expect(strait.uploads).toBe(want.uploads);
  }
  for (const name of want.result_refs ?? []) {
    const row = strait.journal().find((each) => each.name === name);
    expect(row?.result_ref).toBeDefined();
    expect(row !== undefined && "result" in row).toBe(false);
  }
  expect(strait.badBodies).toBe(0);
};

for (const [intake, flavor] of [
  ["direct", "promise"],
  ["http", "promise"],
  ["direct", "effect"],
  ["http", "effect"],
  ["stream", "promise"],
  ["stream", "effect"],
] as const) {
  describe(`flows.json through the ${intake} intake, ${flavor} API`, () => {
    for (const flow of cases) {
      test(`flows.json: ${flow.name}`, async () => {
        const call = {
          ...flowsFile.call,
          ...flow.call,
        } as unknown as Wire.Call;
        const drive = new Drive({
          script: flow.strait ?? {},
          journal: call.journal,
          intake,
        });
        const ran: Ran = [];
        const outcome = await drive.send(call, flowIn(flavor, flow.code, ran));
        await check(flow, drive, outcome, ran);
      });
    }
  });
}

/** A date far ahead, so a sleep until it waits. */
const later = "2099-01-01T00:00:00.000Z";

/** Waits until the signal of a step fires, and tells the test. */
const untilAborted = (signal: AbortSignal, aborted: () => void) =>
  new Promise<number>((resolve) => {
    signal.addEventListener("abort", () => {
      aborted();
      resolve(0);
    });
  });

describe("waits", () => {
  test("SDK-101: step.sleep and step.sleepUntil suspend the request: the call answers waiting and no host time is spent", async () => {
    const drive = new Drive();
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.sleep("nap", "1h");
        await step.sleepUntil("until", new Date(later));
        return step.run("after", () => {
          ran.add("after");
          return 1;
        });
      }
    );
    const started = performance.now();
    const first = await drive.call(flow);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(first.outcome).toBe("waiting");
    expect(first.blocked).toEqual([await keyOfRef({ name: "nap" })]);
    expect(drive.requests()[0]?.steps[0]?.wait).toEqual({ ms: 3_600_000 });
    expect(drive.strait.resolveWait("nap")).toBe(true);

    const second = await drive.call(flow);
    expect(second.outcome).toBe("waiting");
    expect(second.blocked).toEqual([await keyOfRef({ name: "until" })]);
    expect(drive.requests().at(-1)?.steps[0]?.wait).toEqual({ until: later });
    drive.strait.resolveWait("until");

    const third = await drive.call(flow);
    expect(third).toMatchObject({ outcome: "completed", output: 1 });
    expect(ran.get("after")).toBe(1);
  });

  test("SDK-101: a sleep above 30 days and a time that is not a time are errors the code sees, and nothing is saved", async () => {
    const drive = new Drive();
    const seen: string[] = [];
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        for (const wait of [
          () => step.sleep("long", "31d"),
          () => step.sleepUntil("when", "not a time"),
        ]) {
          try {
            // biome-ignore lint/performance/noAwaitInLoops: one wait after the other
            await wait();
          } catch (error) {
            seen.push((error as WorkflowError).type ?? "");
          }
        }
        return seen;
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome.output).toEqual([
      "strait.wait_too_long",
      "strait.invalid_step",
    ]);
    expect(drive.strait.requests).toHaveLength(0);
  });

  test("SDK-102: step.waitForEvent returns the payload of the event, checked by its schema", async () => {
    const drive = new Drive();
    const tracking: StandardSchema<unknown, { tracking: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) =>
          typeof (value as { tracking?: unknown }).tracking === "string"
            ? { value: value as { tracking: string } }
            : { issues: [{ message: "a tracking number" }] },
      },
    };
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const shipped = await step.waitForEvent("shipped", {
          event: "order.shipped:ord_1",
          filter: {
            eq: [
              ["status", "shipped"],
              ["boxes", 2],
              ["gift", false],
            ],
            ne: [["cancelled_at", null]],
          },
          schema: tracking,
        });
        return shipped?.tracking ?? "none";
      }
    );
    const first = await drive.call(flow);
    expect(first.outcome).toBe("waiting");
    // Strait reads each value of a condition as text: a number or a boolean goes as its text, null as "<nil>".
    expect(drive.requests()[0]?.steps[0]?.wait).toEqual({
      event: "order.shipped:ord_1",
      filter: {
        eq: [
          ["status", "shipped"],
          ["boxes", "2"],
          ["gift", "false"],
        ],
        ne: [["cancelled_at", "<nil>"]],
      },
    });
    drive.strait.resolveWait("shipped", {
      result: { tracking: "t1", status: "shipped" },
    });
    const second = await drive.call(flow);
    expect(second).toMatchObject({ outcome: "completed", output: "t1" });
  });

  test("SDK-102: step.waitForEvent and an event wait of step.select take an Effect Schema as it is and give what it decodes", async () => {
    const drive = new Drive();
    const Paid = Schema.Struct({ amount: Schema.NumberFromString });
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const paid = await step.waitForEvent("paid", {
          event: "order.paid:ord_1",
          schema: Paid,
        });
        const picked = await step.select("pick", {
          approved: { event: "approved:ord_1", schema: Paid },
          timeout: { sleep: "1d" },
        });
        const approved = picked.label === "approved" ? picked.value : null;
        return { paid: paid?.amount ?? 0, approved: approved?.amount ?? 0 };
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("paid", { result: { amount: "5" } });
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("pick", {
      decided_by: "approved",
      result: { amount: "7" },
    });
    expect(await drive.call(flow)).toMatchObject({
      outcome: "completed",
      output: { paid: 5, approved: 7 },
    });
  });

  test("SDK-102: a payload that does not fit the Effect Schema of the wait is strait.invalid_result", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.waitForEvent("paid", {
          event: "order.paid:ord_1",
          schema: Schema.Struct({ amount: Schema.Number }),
        })
    );
    await drive.call(flow);
    drive.strait.resolveWait("paid", { result: { amount: "five" } });
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).toMatchObject({
      type: "strait.invalid_result",
      retry: false,
    });
    expect(outcome.error?.message).toContain("amount:");
  });

  test("SDK-102: a wait for an event with a timeout gives null when the timeout came first", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const payload = await step.waitForEvent("approved", {
          event: "approved:ord_1",
          timeout: "1h",
        });
        return { payload };
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    expect(drive.requests()[0]?.steps[0]?.wait).toEqual({
      event: "approved:ord_1",
      timeout_ms: 3_600_000,
    });
    drive.strait.resolveWait("approved", { timed_out: true });
    const second = await drive.call(flow);
    expect(second).toMatchObject({
      outcome: "completed",
      output: { payload: null },
    });
  });

  test("SDK-103: step.invoke starts a job and a workflow with their input, the parent waits durably, and it gets the output of each child", async () => {
    const drive = new Drive();
    const sendEmail = defineJob(
      { slug: "send-email", input: z.object({ to: z.string() }) },
      () => ({ sent: true })
    );
    const double = defineWorkflow(
      { slug: "double" },
      (input: { n: number }) => input.n * 2
    );
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const email = await step.invoke("email", sendEmail, {
          to: "a@example.com",
        });
        const doubled = await step.invoke(
          "double",
          double,
          { n: 2 },
          { version: "v7", timeout: "1h" }
        );
        return { sent: email.sent, doubled };
      }
    );
    const first = await drive.call(flow);
    expect(first.outcome).toBe("waiting");
    expect(first.blocked).toEqual([await keyOfRef({ name: "email" })]);
    expect(drive.requests()[0]?.steps[0]?.wait).toEqual({
      invoke: { kind: "job", slug: "send-email" },
      input: { to: "a@example.com" },
    });
    drive.strait.resolveWait("email", {
      result: { sent: true },
      child: { run_id: "run_01h455vb4pex5vsknk084sn05a", state: "completed" },
    });

    const second = await drive.call(flow);
    expect(second.outcome).toBe("waiting");
    expect(drive.requests().at(-1)?.steps[0]?.wait).toEqual({
      invoke: { kind: "workflow", slug: "double", version: "v7" },
      input: { n: 2 },
      timeout_ms: 3_600_000,
    });
    drive.strait.resolveWait("double", { result: 4 });

    const third = await drive.call(flow);
    expect(third).toMatchObject({
      outcome: "completed",
      output: { sent: true, doubled: 4 },
    });
  });
});

describe("groups and markers", () => {
  test("SDK-105: patched, select, all, race and defer each record their outcome, so a replay takes the same path", async () => {
    const drive = new Drive();
    const ran = new Counter();
    const counted =
      <T>(name: string, value: T) =>
      () => {
        ran.add(name);
        return value;
      };
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const isNew = await step.patched("new-tax");
        const picked = await step.select("pick", {
          approved: { event: "approved:ord_1" },
          late: { sleep: "1d" },
        });
        const both = await step.all("both", {
          a: (branch) => branch.run("a", counted("a", 1)),
          b: (branch) => branch.run("b", counted("b", 2)),
        });
        const fastest = await step.race("fastest", {
          x: (branch) => branch.run("x", counted("x", "x")),
          y: async (branch) => {
            await branch.sleep("y-nap", "1h");
            return "y";
          },
        });
        await step.defer("undo", counted("undo", null));
        return { isNew, picked, both, fastest };
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("pick", {
      decided_by: "approved",
      result: { by: "ana" },
    });
    const done = await drive.call(flow);
    const output = {
      isNew: true,
      picked: { label: "approved", value: { by: "ana" } },
      both: { a: 1, b: 2 },
      fastest: { label: "x", value: "x" },
    };
    expect(done).toMatchObject({ outcome: "completed", output });
    const rows = drive.strait.journal().map((row) => `${row.type}:${row.name}`);
    expect(rows).toEqual(
      expect.arrayContaining([
        "patched:new-tax",
        "select:pick",
        "run:a",
        "run:b",
        "race:fastest",
        "defer:undo",
      ])
    );

    const requests = drive.strait.requests.length;
    const replay = await drive.call(flow);
    expect(replay).toMatchObject({ outcome: "completed", output });
    expect(drive.strait.requests).toHaveLength(requests);
    expect([ran.get("a"), ran.get("b"), ran.get("x"), ran.get("undo")]).toEqual(
      [1, 1, 1, 0]
    );
  });

  test("SDK-105: an all of a list gives a list in order under a concurrency of 1, and without failFast a branch error waits for every branch", async () => {
    const drive = new Drive();
    const order: string[] = [];
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const listed = await step.all(
          "listed",
          [
            (branch) => branch.run("one", () => 1),
            (branch) => branch.run("two", () => 2),
          ],
          { concurrency: 1 }
        );
        let failure = "";
        try {
          await step.all("failing", [
            (branch) =>
              branch.run("bad", () => {
                throw new WorkflowError("nope", { type: "bad", retry: false });
              }),
            (branch) =>
              branch.run("good", () => {
                order.push("good");
                return 1;
              }),
          ]);
        } catch (error) {
          failure = (error as WorkflowError).type ?? "";
        }
        return { listed, failure };
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome).toMatchObject({
      outcome: "completed",
      output: { listed: [1, 2], failure: "bad" },
    });
    expect(order).toEqual(["good"]);
  });

  test("SDK-105: a group with no branches takes its counter, saves nothing and gives an empty list", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        const none = await step.all("pages", []);
        await step.run("pages", () => 1);
        return none;
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome).toMatchObject({ outcome: "completed", output: [] });
    expect(drive.requests()[0]?.steps[0]).toMatchObject({
      name: "pages",
      counter: 1,
    });
  });
});

/** The journal of a run that registered two cleanups and ended as `end` says. */
const endedRun = async (
  end: "completed" | "failed" | "canceled"
): Promise<readonly Wire.Row[]> => {
  const drive = new Drive({
    script:
      end === "canceled"
        ? { errors: [{ request: 3, status: 410, code: "run_ended" }] }
        : {},
  });
  const flow = defineWorkflow(
    { slug: "flow" },
    async (_input: unknown, step) => {
      await step.defer("release", () => undefined);
      await step.defer("refund", () => undefined);
      await step.run("charge", () => 1);
      if (end === "failed") {
        throw new Error("the charge was lost");
      }
      return 1;
    }
  );
  const outcome = await drive.call(flow);
  expect(outcome.outcome).toBe(end === "canceled" ? "stopped" : end);
  return drive.strait.journal();
};

describe("cleanups", () => {
  for (const end of ["completed", "failed", "canceled"] as const) {
    test(`SDK-108: after a run that ended ${end}, the cleanups run in reverse order, each a step with the key of its defer`, async () => {
      const parent = await endedRun(end);
      const keys: string[] = [];
      const ran: string[] = [];
      const flow = defineWorkflow(
        { slug: "flow" },
        async (_input: unknown, step) => {
          for (const name of ["release", "refund"]) {
            // biome-ignore lint/performance/noAwaitInLoops: the cleanups register in order
            await step.defer(name, (info) => {
              ran.push(name);
              keys.push(info.key);
            });
          }
          await step.run("charge", () => 1);
          return 1;
        }
      );
      const drive = new Drive();
      const outcome = await drive.call(flow, {
        run_id: "run_01h455vb4pex5vsknk084sn03c",
        cleanup: {
          run_id: baseCall.run_id,
          journal: parent,
          steps: parent.length,
        },
      });
      expect(outcome.outcome).toBe("completed");
      expect(ran).toEqual(["refund", "release"]);
      expect(keys).toEqual([
        await keyOfRef({ name: "refund" }),
        await keyOfRef({ name: "release" }),
      ]);
      expect(
        drive.strait.journal().map((row) => `${row.type}:${row.name}`)
      ).toEqual(["cleanup:refund", "cleanup:release"]);
    });
  }

  test("SDK-108: a cleanup with tries left runs again, as a step does", async () => {
    const parent = await endedRun("completed");
    let tries = 0;
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        await step.defer("release", () => undefined);
        await step.defer("refund", () => {
          tries += 1;
          if (tries === 1) {
            throw new Error("the bank is busy");
          }
        });
        return 1;
      }
    );
    const drive = new Drive({ script: { tries: { refund: 2 } } });
    const outcome = await drive.call(flow, {
      run_id: "run_01h455vb4pex5vsknk084sn03c",
      cleanup: {
        run_id: baseCall.run_id,
        journal: parent,
        steps: parent.length,
      },
    });
    expect(outcome.outcome).toBe("completed");
    expect(tries).toBe(2);
  });
});

describe("cancel and deadline", () => {
  test("SDK-116: a run canceled while a step runs: the save answer run_ended stops the call and the signal of the step fires", async () => {
    let aborted = false;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const drive = new Drive({
      script: { errors: [{ request: 1, status: 410, code: "run_ended" }] },
    });
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.all("both", [
          (branch) =>
            branch.run("long", (info) => {
              const ended = untilAborted(info.signal, () => {
                aborted = true;
              });
              started();
              return ended;
            }),
          // Its save ends the run, so it waits until the long step runs and listens to its signal.
          (branch) =>
            branch.run("quick", async () => {
              await running;
              return 2;
            }),
        ])
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("stopped");
    expect(aborted).toBe(true);
  });

  test("SDK-116: the deadline of the run stops the call and fires the signal of the step that runs", async () => {
    let aborted = false;
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("long", (info) =>
          untilAborted(info.signal, () => {
            aborted = true;
          })
        )
    );
    const deadline = new Date(Date.now() + 150).toISOString();
    const outcome = await drive.call(flow, { deadline });
    expect(outcome).toMatchObject({
      outcome: "stopped",
      message: "the run reached its deadline",
    });
    expect(aborted).toBe(true);
    expect(drive.strait.requests).toHaveLength(0);
  });

  test("SDK-116: the host cancels the call: interrupting its fiber fires the signal of the step that runs", async () => {
    const drive = new Drive();
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let abort: () => void = () => undefined;
    const aborted = new Promise<void>((resolve) => {
      abort = resolve;
    });
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("long", (info) => {
          started();
          return untilAborted(info.signal, abort);
        })
    );
    const fiber = Effect.runFork(drive.program(drive.nextCall(), flow));
    await running;
    await Effect.runPromise(Fiber.interrupt(fiber));
    await aborted;
    expect(drive.strait.requests).toHaveLength(0);
  });
});
