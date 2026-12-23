import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { defineJob } from "../../src/job/define";
import type { Step } from "../../src/workflow/index";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import { Drive } from "./drive";

const never = "" as never;
const long = "n".repeat(256);
const branch = () => 1;
const many = Array.from({ length: 201 }, () => branch);

/** Each wrong use of a step, the type of the error the code gets, and the words that say how to fix it. */
const mistakes: readonly (readonly [
  string,
  (step: Step) => unknown,
  string,
  string,
])[] = [
  ["a run with no name", (s) => s.run("", branch), "invalid_step", "name"],
  [
    "a run with a long name",
    (s) => s.run(long, branch),
    "invalid_step",
    "name",
  ],
  [
    "a run with no function",
    (s) => s.run("a", undefined as never),
    "invalid_step",
    "needs a function to run",
  ],
  [
    "a sleep of words",
    (s) => s.sleep("a", "soon" as never),
    "invalid_step",
    "write milliseconds",
  ],
  ["a sleep below 0", (s) => s.sleep("a", -1), "invalid_step", "0 or more"],
  [
    "a sleep of 31 days",
    (s) => s.sleep("a", "31d"),
    "wait_too_long",
    "30 days",
  ],
  [
    "a sleep until no time",
    (s) => s.sleepUntil("a", "tomorrow"),
    "invalid_step",
    "RFC 3339",
  ],
  [
    "an event with no key",
    (s) => s.waitForEvent("a", { event: "" }),
    "invalid_step",
    "event key",
  ],
  [
    "an event that is no object",
    (s) => s.waitForEvent("a", "paid" as never),
    "invalid_step",
    "object with the event key",
  ],
  [
    "an event timeout of words",
    (s) => s.waitForEvent("a", { event: "e", timeout: "later" as never }),
    "invalid_step",
    "The timeout of the wait",
  ],
  [
    "an event timeout of 0",
    (s) => s.waitForEvent("a", { event: "e", timeout: 0 }),
    "invalid_step",
    "1 ms to 30 days",
  ],
  [
    "an event filter that is a list",
    (s) => s.waitForEvent("a", { event: "e", filter: { eq: 1n } as never }),
    "invalid_step",
    "eq, ne and has",
  ],
  [
    "an invoke of nothing",
    (s) => s.invoke("a", {} as never, never),
    "invalid_step",
    "target of an invoke",
  ],
  [
    "an invoke of a bad slug",
    (s) => s.invoke("a", { slug: "", run: branch } as never, never),
    "invalid_step",
    "slug",
  ],
  [
    "an invoke of a long version",
    (s) =>
      s.invoke("a", { slug: "j", run: branch } as never, never, {
        version: "v".repeat(129),
      }),
    "invalid_step",
    "version",
  ],
  [
    "an invoke timeout below 1 ms",
    (s) =>
      s.invoke("a", { slug: "j", run: branch } as never, never, { timeout: 0 }),
    "invalid_step",
    "1 ms to 30 days",
  ],
  [
    "an invoke input that is not JSON",
    (s) => s.invoke("a", { slug: "j", run: branch } as never, 1n as never),
    "not_json",
    "BigInt",
  ],
  ["a select of nothing", (s) => s.select("a", {}), "invalid_step", "1 to"],
  [
    "a select with a blank label",
    (s) => s.select("a", { "": { sleep: 1 } }),
    "invalid_step",
    "label",
  ],
  [
    "a select of a wait that is none",
    (s) => s.select("a", { x: {} as never }),
    "invalid_step",
    "is not a wait",
  ],
  [
    "a select of a string",
    (s) => s.select("a", { x: "1h" as never }),
    "invalid_step",
    "is not a wait",
  ],
  [
    "a select until no time",
    (s) => s.select("a", { x: { until: "never" } }),
    "invalid_step",
    "RFC 3339",
  ],
  ["a race of nothing", (s) => s.race("a", {}), "invalid_step", "1 to"],
  [
    "a race with a bad name",
    (s) => s.race("", { x: branch }),
    "invalid_step",
    "race name",
  ],
  [
    "a race with a blank label",
    (s) => s.race("a", { "": branch }),
    "invalid_step",
    "label",
  ],
  [
    "an all of too many branches",
    (s) => s.all("a", many),
    "invalid_step",
    "not 201",
  ],
  [
    "an all with a concurrency of 0",
    (s) => s.all("a", [branch], { concurrency: 0 }),
    "invalid_step",
    "whole number of at least 1",
  ],
  [
    "a defer with no function",
    (s) => s.defer("a", undefined as never),
    "invalid_step",
    "needs a cleanup function",
  ],
];

describe("a wrong use of a step", () => {
  for (const [what, use, type, fix] of mistakes) {
    test(`${what} is strait.${type}, saves nothing and can be caught`, async () => {
      const drive = new Drive();
      let caught: unknown;
      const outcome = await drive.call(
        defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
          try {
            await use(step);
          } catch (error) {
            caught = error;
          }
          // The mistake leaves the branch usable.
          return step.run("after", () => "went on");
        })
      );
      expect(caught).toBeInstanceOf(WorkflowError);
      expect(caught).toMatchObject({ type: `strait.${type}`, retry: false });
      expect((caught as Error).message).toContain(fix);
      expect(outcome).toMatchObject({
        outcome: "completed",
        output: "went on",
      });
      expect(drive.strait.journal().map((row) => row.name)).toEqual(["after"]);
    });
  }

  test("groups that nest until their path is too long are refused", async () => {
    const drive = new Drive();
    const nest = (step: Step, left: number): Promise<unknown> =>
      left === 0
        ? Promise.resolve("deep")
        : step.all("g".repeat(250), [(inner) => nest(inner, left - 1)]);
    const outcome = await drive.call(
      defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
        nest(step, 40)
      )
    );
    expect(outcome.error?.type).toBe("strait.invalid_step");
    expect(outcome.error?.message).toContain("nest fewer groups");
  });

  test("a select takes a time, an event with a filter and a child, and gives the label that resolved", async () => {
    const drive = new Drive();
    const flow = defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
      step.select("first", {
        at: { until: new Date("2099-01-01T00:00:00Z") },
        paid: {
          event: "paid",
          timeout: "1h",
          filter: { eq: [["amount", 5]], ne: [["test", true]] },
        },
        child: {
          invoke: defineJob({ slug: "job", input: z.number() }, (n) => n),
          input: 1,
        },
      })
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    expect(drive.requests()[0]?.steps[0]?.branches).toEqual({
      at: { until: "2099-01-01T00:00:00.000Z" },
      paid: {
        event: "paid",
        timeout_ms: 3_600_000,
        filter: { eq: [["amount", "5"]], ne: [["test", "true"]] },
      },
      child: { invoke: { kind: "job", slug: "job" }, input: 1 },
    });
    // An event wait that timed out gives null under its own label.
    drive.strait.resolveWait("first", { decided_by: "paid", timed_out: true });
    expect((await drive.call(flow)).output).toEqual({
      label: "paid",
      value: null,
    });
  });
});

describe("a group whose first failure decides it", () => {
  test("failFast ends the all with the error of its branch and stops the others; a replay gives the same error", async () => {
    const drive = new Drive();
    let late = 0;
    const flow = defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
      step.all(
        "both",
        {
          bad: (b) =>
            b.run("bad", () => {
              throw new WorkflowError("declined", {
                type: "declined",
                retry: false,
              });
            }),
          slow: async (b) => {
            await b.sleep("nap", "1h");
            late += 1;
          },
        },
        { failFast: true }
      )
    );
    const first = await drive.call(flow);
    expect(first.error).toMatchObject({ type: "declined" });
    const requests = drive.strait.requests.length;
    const replay = await drive.call(flow);
    expect(replay.error).toMatchObject({ type: "declined" });
    expect(drive.strait.requests).toHaveLength(requests);
    expect(late).toBe(0);
  });

  test("a value of a branch that is not JSON is the failure of that branch", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
        step.race("r", { a: () => 1n as never })
      )
    );
    expect(outcome.error?.type).toBe("strait.not_json");
    expect(drive.strait.journal()[0]).toMatchObject({
      name: "r",
      state: "failed",
      decided_by: "a",
    });
  });
});
