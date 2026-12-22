import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import replayFile from "../../contracts/protocol/workflow/v1/testdata/vectors/replay.json";
import type { StandardSchema, Step } from "../../src/workflow/index";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { Counter } from "./counter";
import { Drive } from "./drive";

/** A step key: 32 lowercase hex characters. */
const stepKeyPattern = /^[0-9a-f]{32}$/u;

interface Entry {
  readonly branch?: string;
  readonly counter?: number;
  readonly name: string;
  readonly type: string;
}

/** One step of a replay vector, as code. */
const stepOf = async (step: Step, entry: Entry): Promise<void> => {
  switch (entry.type) {
    case "run":
      await step.run(entry.name, () => 1);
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
const codeOf = (code: readonly Entry[]) =>
  defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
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
              await stepOf(branch, entry);
            }
            return 1;
          },
        ])
      );
      await step.race(group, branches);
    }
    for (const entry of plain) {
      // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
      await stepOf(step, entry);
    }
    return 1;
  });

describe("replay.json", () => {
  for (const vector of replayFile.cases) {
    test(`SDK-097: ${vector.name}`, async () => {
      const drive = new Drive({
        script: { errors: [{ request: 1, status: 410, code: "run_ended" }] },
        journal: vector.journal as readonly Wire.Row[],
      });
      const outcome = await drive.call(codeOf(vector.code));
      const requests = drive.requests();
      switch (vector.want) {
        case "new_work":
          expect(requests.length).toBeGreaterThan(0);
          expect(requests[0]?.met).toBe(vector.met);
          break;
        case "blocked":
          expect(outcome.outcome).toBe("waiting");
          expect(outcome.met).toBe(vector.met);
          break;
        case "end":
          expect(outcome.outcome).toBe("completed");
          expect(outcome.met).toBe(vector.met);
          break;
        case "code_changed":
          expect(outcome.outcome).toBe("code_changed");
          expect(outcome.met).toBe(vector.met);
          expect(requests).toEqual([]);
          break;
        default:
          throw new Error(`unknown want ${vector.want}`);
      }
    });
  }
});

describe("replay", () => {
  test("SDK-095: steps that already ran are skipped on replay and return the saved value", async () => {
    const drive = new Drive();
    const ran = new Counter();
    let version = 1;
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        const a = await step.run("a", () => {
          ran.add("a");
          return { version };
        });
        await step.sleep("nap", 1000);
        const b = await step.run("b", () => {
          ran.add("b");
          return "b";
        });
        return { a, b };
      }
    );
    const first = await drive.call(workflow);
    expect(first.outcome).toBe("waiting");
    expect(ran.get("a")).toBe(1);

    const journal = drive.strait.journal();
    expect(journal.map((row) => row.name)).toEqual(["a", "nap"]);
    version = 2;
    const second = await drive.call(workflow, {
      journal: journal.map((row) =>
        row.name === "nap" ? { ...row, state: "completed" } : row
      ),
    });
    expect(second.outcome).toBe("completed");
    expect(second.output).toEqual({ a: { version: 1 }, b: "b" });
    expect(ran.get("a")).toBe(1);
    expect(ran.get("b")).toBe(1);
  });

  test("SDK-096: a name used twice gets the next counter, and a replay matches by name and counter", async () => {
    const drive = new Drive();
    const ran = new Counter();
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        const pages: unknown[] = [];
        for (const page of [10, 20, 30]) {
          pages.push(
            // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
            await step.run("fetch", (info) => {
              ran.add("fetch");
              return {
                page,
                key: info.key,
                idempotencyKey: info.idempotencyKey,
              };
            })
          );
        }
        return pages;
      }
    );
    const first = await drive.call(workflow);
    expect(first.outcome).toBe("completed");
    const rows = drive.strait.journal();
    expect(rows.map((row) => [row.name, row.counter ?? 0])).toEqual([
      ["fetch", 0],
      ["fetch", 1],
      ["fetch", 2],
    ]);
    const second = await drive.call(workflow);
    expect(second.output).toEqual(first.output);
    expect(ran.get("fetch")).toBe(3);
    const keys = (
      first.output as Array<{ key: string; idempotencyKey: string }>
    ).map((page) => page.key);
    expect(new Set(keys).size).toBe(3);
    for (const page of first.output as Array<{
      key: string;
      idempotencyKey: string;
    }>) {
      expect(page.key).toMatch(stepKeyPattern);
      expect(page.idempotencyKey).toBe(`ik_flow_${page.key}`);
    }
  });

  test("SDK-097: a renamed step ends the call with code_changed before any new work", async () => {
    const drive = new Drive();
    const ran = new Counter();
    const before = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        await step.run("a", () => 1);
        await step.sleep("nap", 1000);
        return 1;
      }
    );
    await drive.call(before);
    const saves = drive.strait.saves.length;
    const after = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        await step.run("a2", () => {
          ran.add("a2");
          return 1;
        });
        return 1;
      }
    );
    const outcome = await drive.call(after);
    expect(outcome.outcome).toBe("code_changed");
    expect(outcome.message).toContain("met 0 of the 2 rows");
    expect(ran.get("a2")).toBe(0);
    expect(drive.strait.saves.length).toBe(saves);
  });

  test("SDK-097: a step of another type under the same key ends the call with code_changed", async () => {
    const drive = new Drive({
      journal: [{ name: "a", type: "run", state: "completed", result: 1 }],
    });
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
        await step.sleep("a", 1000);
        return 1;
      })
    );
    expect(outcome.outcome).toBe("code_changed");
    expect(outcome.message).toContain(
      "is a run in the journal and a sleep in the code"
    );
  });
});

/** A schema that wants an object with a number `total`, and gives the total doubled. */
const doubledTotal: StandardSchema<unknown, number> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { total?: unknown }).total === "number"
        ? { value: (value as { total: number }).total * 2 }
        : { issues: [{ message: "total must be a number" }] },
  },
};

describe("step schema", () => {
  test("SDK-098: the schema checks the result on the first run and on replay, and gives its output", async () => {
    const drive = new Drive();
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        const doubled: number = await step.run("total", () => ({ total: 21 }), {
          schema: doubledTotal,
        });
        return doubled;
      }
    );
    const first = await drive.call(workflow);
    expect(first.output).toBe(42);
    expect(drive.strait.journal()[0]?.result).toEqual({ total: 21 });
    const second = await drive.call(workflow);
    expect(second.output).toBe(42);
  });

  test("SDK-098: a saved result of the wrong shape is a typed error on replay, not a silent coercion", async () => {
    const drive = new Drive({
      journal: [
        {
          name: "total",
          type: "run",
          state: "completed",
          result: { total: "21" },
        },
      ],
    });
    const ran = new Counter();
    let seen: unknown;
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
        try {
          return await step.run(
            "total",
            () => {
              ran.add("total");
              return { total: 21 };
            },
            { schema: doubledTotal }
          );
        } catch (error) {
          seen = error;
          throw error;
        }
      })
    );
    expect(seen).toBeInstanceOf(WorkflowError);
    expect((seen as WorkflowError).type).toBe("strait.invalid_result");
    expect((seen as WorkflowError).step).toMatch(stepKeyPattern);
    expect(ran.get("total")).toBe(0);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.invalid_result");
    expect(outcome.error?.retry).toBe(false);
    // The step did not fail: Strait would look for a failed row of its key, find none and lose the error.
    expect(outcome.step).toBeUndefined();
  });

  test("SDK-098: a first run whose result does not fit the schema fails the step and is not tried again", async () => {
    const drive = new Drive({ script: { tries: { total: 3 } } });
    const ran = new Counter();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run(
          "total",
          () => {
            ran.add("total");
            return { total: "not a number" };
          },
          { schema: doubledTotal }
        )
      )
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.invalid_result");
    expect(ran.get("total")).toBe(1);
    expect(drive.strait.journal().map((row) => row.state)).toEqual(["failed"]);
  });
});

describe("step schema: an Effect Schema as it is", () => {
  const Total = Schema.Struct({ total: Schema.NumberFromString });

  test("SDK-098: step.run takes an Effect Schema as it is: the result is saved encoded and decoded on the first run and on replay", async () => {
    const drive = new Drive();
    const seen: unknown[] = [];
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        const saved = await step.run("total", () => ({ total: 21 }), {
          schema: Total,
        });
        seen.push(saved);
        return saved.total * 2;
      }
    );
    expect((await drive.call(workflow)).output).toBe(42);
    expect(drive.strait.journal()[0]?.result).toEqual({ total: "21" });
    expect((await drive.call(workflow)).output).toBe(42);
    expect(seen).toEqual([{ total: 21 }, { total: 21 }]);
  });

  test("SDK-098: a first run whose result the Effect Schema cannot encode fails the step with strait.invalid_result and is not tried again", async () => {
    const drive = new Drive({ script: { tries: { total: 3 } } });
    const ran = new Counter();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run(
          "total",
          () => {
            ran.add("total");
            return { total: "21" };
          },
          { schema: Total }
        )
      )
    );
    expect(outcome.error).toMatchObject({
      type: "strait.invalid_result",
      retry: false,
    });
    expect(ran.get("total")).toBe(1);
    expect(drive.strait.journal().map((row) => row.state)).toEqual(["failed"]);
  });

  test("SDK-098: a saved result that does not fit an Effect Schema is strait.invalid_result, naming the field", async () => {
    const drive = new Drive({
      journal: [
        {
          name: "total",
          type: "run",
          state: "completed",
          result: { total: 21 },
        },
      ],
    });
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("total", () => ({ total: 21 }), { schema: Total })
      )
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.invalid_result");
    expect(outcome.error?.retry).toBe(false);
    expect(outcome.error?.message).toContain("total:");
  });
});

describe("large values", () => {
  const sized = (bytes: number): string => "x".repeat(bytes - 2);

  test("SDK-099: a result of 256 KiB is inline at the limit, one byte more goes by reference and is fetched back", async () => {
    const drive = new Drive({
      call: { limits: { inline_bytes: 262_144, steps: 1000, branches: 200 } },
    });
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        const atLimit = await step.run("at-limit", () => sized(262_144));
        const above = await step.run("above", () => sized(262_145));
        return { atLimit: atLimit.length, above: above.length };
      }
    );
    const first = await drive.call(workflow);
    expect(first.output).toEqual({ atLimit: 262_142, above: 262_143 });
    const [atLimit, above] = drive.strait.journal();
    expect(atLimit?.result).toBe(sized(262_144));
    expect(atLimit?.result_ref).toBeUndefined();
    expect(above?.result).toBeUndefined();
    expect(above?.result_ref?.size).toBe(262_145);
    expect(drive.strait.uploads).toBe(1);

    const second = await drive.call(workflow);
    expect(second.output).toEqual(first.output);
    expect(drive.strait.downloads).toBe(1);
  });

  test("SDK-099: a value by reference whose bytes do not match its hash is refused", async () => {
    const drive = new Drive({
      call: { limits: { inline_bytes: 1024, steps: 1000, branches: 200 } },
    });
    const workflow = defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
      step.run("big", () => sized(2000))
    );
    await drive.call(workflow);
    const ref = drive.strait.journal()[0]?.result_ref as Wire.ValueRef;
    drive.strait.values.set(
      ref.key,
      new TextEncoder().encode(`"${"y".repeat(1998)}"`)
    );
    const outcome = await drive.call(workflow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.value_unavailable");
  });

  test("SDK-100: a result above 10 MiB fails the step with a typed error that is not tried again", async () => {
    const drive = new Drive({ script: { tries: { big: 3 } } });
    const ran = new Counter();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("big", () => {
          ran.add("big");
          return sized(10_485_761);
        })
      )
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.value_too_large");
    expect(outcome.error?.retry).toBe(false);
    expect(ran.get("big")).toBe(1);
    expect(drive.strait.uploads).toBe(0);
    expect(drive.strait.journal().map((row) => row.state)).toEqual(["failed"]);
  });
});

describe("strict JSON", () => {
  const empties: ReadonlyArray<readonly [string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["an empty object", {}],
    ["an empty list", []],
    ["an empty string", ""],
    ["zero", 0],
    ["false", false],
  ];
  for (const [what, value] of empties) {
    test(`WFL-018: ${what} replays as the same value the code saw`, async () => {
      const drive = new Drive();
      const ran = new Counter();
      const seen: unknown[] = [];
      const workflow = defineWorkflow(
        { name: "flow" },
        async (_input: unknown, step) => {
          const result = await step.run("step", () => {
            ran.add("step");
            return value;
          });
          seen.push(result);
          return { result: result ?? "none" };
        }
      );
      const first = await drive.call(workflow);
      const second = await drive.call(workflow);
      expect(first.outcome).toBe("completed");
      expect(second.output).toEqual(first.output);
      expect(ran.get("step")).toBe(1);
      expect(seen[0]).toEqual(value);
      expect(seen[1]).toEqual(seen[0]);
      const [row] = drive.strait.journal();
      expect(row?.state).toBe("completed");
      expect("result" in (row as object)).toBe(value !== undefined);
    });
  }

  test("WFL-018: the first run gets the value as JSON gives it back, as a replay does", async () => {
    const drive = new Drive();
    const seen: unknown[] = [];
    const workflow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        seen.push(
          await step.run("step", () => ({
            at: new Date(0),
            gone: undefined,
            list: [undefined],
          }))
        );
        return 1;
      }
    );
    await drive.call(workflow);
    await drive.call(workflow);
    expect(seen[0]).toEqual({ at: "1970-01-01T00:00:00.000Z", list: [null] });
    expect(seen[1]).toEqual(seen[0]);
  });

  const notJson: ReadonlyArray<readonly [string, () => unknown]> = [
    ["a BigInt", () => ({ amount: 10n })],
    [
      "a circular object",
      () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        return cycle;
      },
    ],
    ["NaN", () => Number.NaN],
    ["a Map", () => new Map([["a", 1]])],
  ];
  for (const [what, make] of notJson) {
    test(`WFL-019: ${what} fails the step with strait.not_json before anything is saved as completed`, async () => {
      const drive = new Drive({ script: { tries: { step: 3 } } });
      const ran = new Counter();
      const outcome = await drive.call(
        defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
          step.run("step", () => {
            ran.add("step");
            return make();
          })
        )
      );
      expect(outcome.outcome).toBe("failed");
      expect(outcome.error?.type).toBe("strait.not_json");
      expect(outcome.error?.retry).toBe(false);
      expect(ran.get("step")).toBe(1);
      for (const row of drive.strait.journal()) {
        expect(row.state).not.toBe("completed");
        expect(row.result).toBeUndefined();
      }
    });
  }
});

describe("the step API", () => {
  test("two steps started at once on one branch are refused with a hint to use a group", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
        await Promise.all([step.run("a", () => 1), step.run("b", () => 2)]);
        return 1;
      })
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.type).toBe("strait.invalid_step");
    expect(outcome.error?.message).toContain("use step.all");
  });

  test("a step called on the outer step while a race is open is refused", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
        await step.race("fastest", { eu: () => step.run("call", () => 1) });
        return 1;
      })
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error?.message).toContain(
      "Use the step that the branch function receives"
    );
  });

  test("SDK-105: a patch id that is the name of a step of its branch is refused with strait.invalid_step, in either order, before anything is saved", async () => {
    const orders: Readonly<Record<string, (step: Step) => Promise<unknown>>> = {
      "patched first": async (step: Step) => {
        await step.patched("ship");
        return step.run("ship", () => "v2");
      },
      "run first": async (step: Step) => {
        await step.run("ship", () => "v1");
        return step.patched("ship");
      },
    };
    for (const [order, code] of Object.entries(orders)) {
      const drive = new Drive();
      // biome-ignore lint/performance/noAwaitInLoops: one order at a time, each against its own Strait
      const outcome = await drive.call(
        defineWorkflow({ name: "flow" }, (_input: unknown, step) => code(step))
      );
      expect(outcome.outcome, order).toBe("failed");
      expect(outcome.error?.type, order).toBe("strait.invalid_step");
      expect(outcome.error?.retry, order).toBe(false);
      expect(outcome.error?.message, order).toContain("one step key");
      expect(outcome.error?.message, order).toContain('"ship-patch"');
      // The step before the clash is saved; the clash itself saves nothing.
      expect(drive.strait.journal(), order).toHaveLength(1);
    }
  });

  test("SDK-105: a patch id used by a step of another branch, or a patch asked twice, is not a clash", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
        const first = await step.patched("ship");
        const again = await step.patched("ship");
        const all = await step.all("both", {
          eu: (branch) => branch.run("ship", () => 1),
        });
        return { first, again, all };
      })
    );
    expect(outcome).toMatchObject({
      outcome: "completed",
      output: { first: true, again: true, all: { eu: 1 } },
    });
  });
});

describe("the saver", () => {
  const twoSteps = (ran: Counter) =>
    defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
      await step.run("a", () => {
        ran.add("a");
        return "a";
      });
      return step.run("b", () => {
        ran.add("b");
        return "b";
      });
    });

  test("a save answered 503 is sent again with the same bytes, and the step does not run again", async () => {
    const drive = new Drive({
      script: {
        errors: [{ request: 1, status: 503, code: "service_unavailable" }],
      },
    });
    const ran = new Counter();
    const outcome = await drive.call(twoSteps(ran));
    expect(outcome.outcome).toBe("completed");
    expect(outcome.output).toBe("b");
    expect(drive.strait.requests[0]).toBe(drive.strait.requests[1] as string);
    expect(drive.strait.requests.length).toBe(3);
    expect(ran.get("a")).toBe(1);
  });

  test("the first save of a call alone carries met", async () => {
    const drive = new Drive();
    await drive.call(twoSteps(new Counter()));
    const requests = drive.requests();
    expect(requests.map((request) => request.met)).toEqual([0, undefined]);
    expect(drive.strait.badBodies).toBe(0);
  });

  test("claim_lost stops the call, and the next step does not run", async () => {
    const drive = new Drive({
      script: { errors: [{ request: 1, status: 409, code: "claim_lost" }] },
    });
    const ran = new Counter();
    const outcome = await drive.call(twoSteps(ran));
    expect(outcome.outcome).toBe("stopped");
    expect(ran.get("b")).toBe(0);
  });

  test("a pause in an answer ends the call with continue before the next step", async () => {
    const drive = new Drive({ script: { pause_on_save: 1 } });
    const ran = new Counter();
    const outcome = await drive.call(twoSteps(ran));
    expect(outcome.outcome).toBe("continue");
    expect(outcome.met).toBe(1);
    expect(ran.get("b")).toBe(0);
  });

  test("race: the first branch that ends decides, and the waits of the others are closed", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.race("fastest", {
          eu: (branch) => branch.run("call", () => 7),
          us: async (branch) => {
            await branch.sleep("nap", "1h");
            return 0;
          },
        })
      )
    );
    expect(outcome.outcome).toBe("completed");
    expect(outcome.output).toEqual({ label: "eu", value: 7 });
    const rows = drive.strait.journal();
    const byName = Object.fromEntries(rows.map((row) => [row.name, row]));
    expect(byName.fastest).toMatchObject({
      type: "race",
      state: "completed",
      decided_by: "eu",
      result: 7,
    });
    expect(byName.call).toMatchObject({
      branch: "fastest:0:eu",
      state: "completed",
      result: 7,
    });
    if (byName.nap !== undefined) {
      expect(byName.nap).toMatchObject({
        branch: "fastest:0:us",
        state: "failed",
      });
    }
    const replay = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.race("fastest", { eu: () => 0, us: () => 0 })
      )
    );
    expect(replay.output).toEqual({ label: "eu", value: 7 });
  });
});

describe("side effects outside steps (SDK-107)", () => {
  test("SDK-107: a side effect outside a step runs again on every call, one inside a step runs once", async () => {
    const { testWorkflow } = await import("../../src/testing/index");
    let outside = 0;
    let inside = 0;
    const flow = defineWorkflow(
      { name: "hazard" },
      async (_input: unknown, step) => {
        outside += 1;
        await step.run("charge", () => {
          inside += 1;
          return { charged: true };
        });
        await step.sleep("wait", "1h");
        await step.sleep("wait-more", "1h");
        return { done: true };
      }
    );
    const run = testWorkflow(flow, {});
    await run.drive();
    await run.advance("1h");
    const outcome = await run.advance("1h");
    expect(outcome.status).toBe("completed");
    // Three calls: the first, and one after each sleep. The plain code ran in each; the step ran once.
    expect(outcome.calls).toBe(3);
    expect(outside).toBe(3);
    expect(inside).toBe(1);
  });
});
