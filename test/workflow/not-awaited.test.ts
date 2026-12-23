/**
 * A run that ends with a step nobody awaited fails and names it (decision 6 of the 0.8.0 plan), and what only looks
 * like that mistake goes on as before.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { Effect, Fiber } from "effect";
import { z } from "zod";
import type { Step as EffectStep, UndeclaredError } from "../../src/effect";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect";
import { defineJob } from "../../src/job/define";
import { testWorkflow } from "../../src/testing";
import type { Step } from "../../src/workflow";
import { defineWorkflow } from "../../src/workflow";
import type { AnyWorkflow } from "./drive";
import { Drive } from "./drive";

const TYPE = "strait.step_not_awaited";
const job = defineJob({ slug: "j", input: z.unknown() }, () => 1);

const promised = (code: (step: Step) => unknown): AnyWorkflow =>
  defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => code(step));

const effectful = (
  code: (step: EffectStep) => Effect.Effect<unknown, UndeclaredError>
): AnyWorkflow =>
  defineEffectWorkflow({ slug: "flow" }, (_input: unknown, step) => code(step));

const names = (drive: Drive) => drive.strait.journal().map((row) => row.name);

const unhandled: unknown[] = [];
const note = (error: unknown) => {
  unhandled.push(error);
};
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", note);
});
afterEach(() => {
  process.off("unhandledRejection", note);
  expect(unhandled).toEqual([]);
});

/** Runs one call and wants the run to fail for the step of this text, with no other try. */
const expectLost = async (
  flow: AnyWorkflow,
  step: string,
  drive = new Drive()
) => {
  const outcome = await drive.call(flow);
  expect(outcome).toMatchObject({
    outcome: "failed",
    error: { type: TYPE, retry: false },
  });
  expect(outcome.error?.message).toContain(step);
  expect(outcome.error?.message).toContain("step.all");
  // Strait looks for a failed row of this key, and a lost step may have none.
  expect(outcome.step).toBeUndefined();
  return drive;
};

const expectCompleted = async (flow: AnyWorkflow, output: unknown) => {
  const drive = new Drive();
  expect(await drive.call(flow)).toMatchObject({
    outcome: "completed",
    output,
  });
  return drive;
};

const settled = <T>(value: T) => sleep(5).then(() => value);

describe("a step nobody awaited fails the run", () => {
  test("when the code returned before the step began: it does not run", async () => {
    let ran = 0;
    const drive = await expectLost(
      promised((step) => {
        step.run("charge", () => {
          ran += 1;
        });
        return "done";
      }),
      'step.run("charge")'
    );
    expect(ran).toBe(0);
    expect(names(drive)).toEqual([]);
  });

  test("when the step runs as the code returns: it ends and is saved", async () => {
    const drive = await expectLost(
      promised(async (step) => {
        await step.run("first", () => 1);
        await new Promise<void>((started) => {
          step.run("charge", () => {
            started();
            return settled("paid");
          });
        });
        return "done";
      }),
      'step.run("charge")'
    );
    expect(drive.strait.journal()).toMatchObject([
      { name: "first" },
      { name: "charge", state: "completed", result: "paid" },
    ]);
  });

  for (const [how, code] of [
    ["worked", () => "paid"],
    [
      "failed",
      () => {
        throw new Error("card refused");
      },
    ],
  ] as const) {
    test(`when it ${how} long before the code returned`, () =>
      expectLost(
        promised(async (step) => {
          await step.run("first", () => 1);
          step.run("charge", code);
          await sleep(20);
          return "done";
        }),
        'step.run("charge")'
      ));
  }

  test("also when its error is ignored, while it runs", () =>
    expectLost(
      promised((step) => {
        step.run("charge", () => 1).catch(() => undefined);
        return "done";
      }),
      'step.run("charge")'
    ));

  // A wait may open before the code returns: then the call ends waiting, and the run fails once the wait is over.
  const kinds: readonly (readonly [
    string,
    (step: Step) => unknown,
    string?,
  ])[] = [
    ["sleep", (s) => s.sleep("x", "1h")],
    ["sleepUntil", (s) => s.sleepUntil("x", "2099-01-01T00:00:00Z")],
    ["waitForEvent", (s) => s.waitForEvent("x", { event: "e" })],
    ["invoke", (s) => s.invoke("x", job, undefined)],
    ["select", (s) => s.select("x", { nap: { sleep: 1 } })],
    ["patched", (s) => s.patched("x")],
    ["race", (s) => s.race("x", { a: () => 1 })],
    ["all", (s) => s.all("x", [(b) => b.sleep("nap", "1h")]), "x:0:0"],
  ];
  for (const [kind, use, branch] of kinds) {
    test(`step.${kind}`, async () => {
      const drive = new Drive();
      const flow = promised((step) => {
        use(step);
        return "done";
      });
      const first = await drive.call(flow);
      if (first.outcome === "waiting") {
        drive.strait.resolveWait(
          branch === undefined ? "x" : "nap",
          { decided_by: "nap" },
          branch
        );
      }
      await expectLost(flow, `step.${kind}("x")`, drive);
    });
  }

  test("in a branch, and a branch that sleeps beside it does not hang the call", async () => {
    const drive = new Drive();
    const flow = promised(async (step) => {
      await step.all("both", {
        lost: (b) => {
          b.run("charge", () => settled(1));
        },
        late: async (b) => {
          await sleep(1);
          await b.sleep("nap", "1h");
        },
      });
      return "done";
    });
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("nap", {}, "both:0:late");
    await expectLost(flow, 'step.run("charge")', drive);
  });

  test("and names three of many", async () => {
    const outcome = await new Drive().call(
      promised((step) => {
        for (const name of ["a", "b", "c", "d", "e"]) {
          step.run(name, () => 1);
        }
        return "done";
      })
    );
    expect(outcome.error?.message).toContain(
      '5 steps that nobody awaited: step.run("a"), step.run("b"), step.run("c") and 2 more'
    );
  });

  test("a cleanup that could not be registered counts too", () =>
    expectLost(
      promised((step) => {
        step.defer("release", undefined as never);
        return "done";
      }),
      'step.defer("release")'
    ));

  test("and the run ends at once, with its cleanups", async () => {
    let released = 0;
    const run = testWorkflow(
      defineWorkflow({ slug: "flow" }, async (_input: undefined, step) => {
        await step.defer("release", () => {
          released += 1;
        });
        step.run("charge", () => 1);
      }),
      { input: undefined }
    );
    expect(await run.drive()).toMatchObject({
      status: "dead_letter",
      calls: 1,
      error: { type: TYPE },
      cleanup: { status: "completed" },
    });
    expect(released).toBe(1);
  });

  test("code that changed is said first", async () => {
    const drive = new Drive({
      journal: [{ name: "old", type: "run", state: "completed" }],
    });
    const outcome = await drive.call(
      promised((step) => {
        step.run("new", () => 1);
        return "done";
      })
    );
    expect(outcome.outcome).toBe("code_changed");
  });
});

describe("what is not that mistake", () => {
  test("a promise that is stored and awaited later, also one that failed meanwhile", () =>
    expectCompleted(
      promised(async (step) => {
        const stored = step.run("a", () => {
          throw new Error("no");
        });
        await sleep(20);
        const caught = await stored.catch((error: Error) => error.message);
        const returned = step.run("b", () => 2);
        const [viaAll] = await Promise.all([returned]);
        return [caught, viaAll];
      }),
      ["no", 2]
    ));

  test("a step that is returned", () =>
    expectCompleted(
      defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
        step.run("a", () => 1)
      ),
      1
    ));

  test("a cleanup nobody awaited: it is registered", async () => {
    const drive = await expectCompleted(
      promised((step) => {
        step.defer("release", () => undefined);
        return "done";
      }),
      "done"
    );
    expect(names(drive)).toEqual(["release"]);
  });

  test("the losers of a race, at any depth, and those of a select", async () => {
    const drive = new Drive();
    const lose = async (branch: Step) => {
      branch.run("slow", () => settled(1));
      await sleep(50);
    };
    const flow = promised(async (step) => {
      const raced = await step.race("r", {
        fast: (b) => b.run("fast", () => "won"),
        slow: lose,
        deep: (b) => b.all("inner", [lose, (d) => d.sleep("nap", "1h")]),
      });
      const picked = await step.select("s", {
        now: { sleep: 1 },
        later: { event: "never" },
      });
      return [raced.label, picked.label];
    });
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("s", { decided_by: "now" });
    expect((await drive.call(flow)).output).toEqual(["fast", "now"]);
  });

  test("the losers of a race that was decided in the same call", () =>
    expectCompleted(
      promised(async (step) => {
        const { label } = await step.race("r", {
          fast: (b) => b.run("fast", () => settled("won")),
          deep: (b) =>
            b.all("inner", [
              async (d) => {
                d.run("slow", () => settled(1));
                await sleep(50);
              },
              (d) => d.sleep("nap", "1h"),
            ]),
        });
        return label;
      }),
      "fast"
    ));

  test("the branches that a failure cancels", () =>
    expectCompleted(
      promised((step) =>
        step
          .all(
            "both",
            {
              bad: () => {
                throw new Error("no");
              },
              slow: async (b) => {
                b.run("slow", () => settled(1));
                await sleep(100);
              },
            },
            { failFast: true }
          )
          .catch((error: Error) => error.message)
      ),
      "no"
    ));

  test("code that returns before its other steps", () =>
    expectCompleted(
      promised(async (step) => {
        if ((await step.run("a", () => 1)) === 1) {
          return "early";
        }
        await step.run("b", () => 2);
      }),
      "early"
    ));

  test("code that throws beside a step: its own error is the error of the run", async () => {
    const outcome = await new Drive().call(
      promised((step) => {
        step.run("a", () => 1);
        throw new Error("mine");
      })
    );
    expect(outcome.error).toEqual({ message: "mine" });
  });

  test("a call that ends waiting", async () => {
    const drive = new Drive();
    const flow = promised(async (step) => {
      await step.sleep("nap", "1h");
      return "done";
    });
    expect((await drive.call(flow)).outcome).toBe("waiting");
  });
});

describe("the Effect API", () => {
  test("a forked step that runs as the code ends fails the run", () =>
    expectLost(
      effectful((step) =>
        Effect.gen(function* () {
          yield* Effect.forkChild(step.run("charge", Effect.succeed(1)), {
            startImmediately: true,
          });
          return "done";
        })
      ),
      'step.run("charge")'
    ));

  test("so does a detached one", () =>
    expectLost(
      effectful((step) =>
        Effect.as(
          Effect.forkDetach(step.sleep("nap", "1h"), {
            startImmediately: true,
          }),
          "done"
        )
      ),
      'step.sleep("nap")'
    ));

  test("a forked step that is joined, and one the code interrupted, do not", () =>
    expectCompleted(
      effectful((step) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            step.run("a", Effect.succeed(1)),
            { startImmediately: true }
          );
          const a = yield* Fiber.join(fiber);
          const lost = yield* Effect.raceFirst(
            step.run("b", Effect.never),
            Effect.as(Effect.sleep("10 millis"), "timer")
          );
          return [a, lost];
        })
      ),
      [1, "timer"]
    ));
});
