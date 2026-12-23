/**
 * `checkDeploy`: which open runs fit new code. A wrong `ok` is the worst answer, so most cases here are ways to get one.
 */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { AnyWorkflow, RunCheck, Step } from "../../src/index";
import {
  checkDeploy,
  defineApp,
  defineError,
  defineJob,
  defineWorkflow,
  RunId,
  WorkflowError,
} from "../../src/index";
import type { JournalRow } from "../../src/testing/index";
import { testWorkflow } from "../../src/testing/index";
import { rejection } from "../client/flavors";
import { sample } from "../support/contract-schema";
import { apiError, json } from "../support/fake-api";
import type { World } from "./world";
import {
  checkOne,
  checkWorld,
  clientOf,
  FLAVORS,
  project,
  refOf,
} from "./world";

type Code = (step: Step, input: unknown) => Promise<unknown>;

const flow = (code: Code) =>
  defineWorkflow({ slug: "flow" }, (input: unknown, step) => code(step, input));

const done = (name: string, more: Partial<JournalRow> = {}): JournalRow => ({
  name,
  type: "run",
  state: "completed",
  result: name,
  ...more,
});
const open = (name: string, type: string): JournalRow => ({
  name,
  type,
  state: "waiting",
});

/** No step of these tests may run. */
const never = (): never => {
  throw new Error("a step ran");
};

const names = (runs: readonly RunCheck[]) => runs.map(({ runId }) => runId);

describe.each(FLAVORS)("checkDeploy of the %s API", (_flavor, check) => {
  const world: World = {
    branchLimit: 200,
    pageRuns: 2,
    answer: ({ path }) => {
      if (path === "/v2/projects/proj_1") {
        return json(200, sample("Project", { id: "proj_1", name: "Shop" }));
      }
      if (path === "/v2/environments/env_1") {
        return json(
          200,
          sample("EnvironmentResponse", { id: "env_1", name: "Production" })
        );
      }
    },
    runs: [
      { id: "run_1", slug: "flow", status: "scheduled" },
      { id: "run_2", slug: "flow", status: "queued", journal: [done("a")] },
      {
        id: "run_3",
        slug: "flow",
        status: "running",
        codeVersion: "v1",
        journal: [done("a"), done("old")],
      },
      {
        id: "run_4",
        slug: "flow",
        status: "waiting",
        journal: [done("a"), open("nap", "sleep")],
      },
      { id: "run_5", slug: "flow", status: "paused", journal: [done("old")] },
      { id: "run_6", slug: "flow", status: "completed", journal: [done("x")] },
      { id: "run_7", slug: "flow", status: "failed", journal: [done("x")] },
      { id: "run_8", slug: "other", status: "waiting" },
      { id: "run_9", slug: "billing", status: "waiting" },
    ],
  };
  const code = flow(async (step) => {
    await step.run("a", never);
    await step.sleep("nap", "1h");
  });

  test("covers every open status on every page, and names what breaks and where", async () => {
    const { fetch, seen } = project(world);
    const found = await check(fetch, [code], { ignoreWorkflows: ["billing"] });
    expect(found.project).toEqual({ id: "proj_1", name: "Shop" });
    expect(found.environment).toEqual({ id: "env_1", name: "Production" });
    expect(found.ignored).toBe(1);
    expect(found.result).toBe("breaks");
    expect(
      found.runs.map(({ runId, status, result }) => [
        String(runId),
        status,
        result,
      ])
    ).toEqual([
      ["run_1", "scheduled", "ok"],
      ["run_2", "queued", "ok"],
      ["run_3", "running", "breaks"],
      ["run_4", "waiting", "ok"],
      ["run_5", "paused", "breaks"],
      ["run_8", "waiting", "not_checked"],
    ]);
    expect(found.runs[2]).toEqual({
      runId: RunId("run_3"),
      workflow: "flow",
      status: "running",
      codeVersion: "v1",
      result: "breaks",
      mismatch: "step_not_met",
      step: "old",
      unmetSteps: ["old"],
      newSteps: ["nap"],
      message:
        'The code does not reach saved steps of the run: run "old". New steps it reaches in their place: sleep "nap".',
    });
    expect(found.runs[5]).toMatchObject({
      workflow: "other",
      codeVersion: null,
      reason: "not_in_app",
    });
    expect([...new Set(seen.map(({ method }) => method))]).toEqual(["GET"]);
  });

  test("says ok only when every run was checked", async () => {
    const [first, second] = world.runs;
    if (first === undefined || second === undefined) {
      throw new Error("no runs");
    }
    const safe = project({ ...world, runs: [first, second] });
    expect((await check(safe.fetch, [code])).result).toBe("ok");
    const none = project({ ...world, runs: [] });
    expect(await check(none.fetch, [code])).toMatchObject({
      result: "ok",
      runs: [],
    });
    const other = project({
      ...world,
      runs: [first, { id: "run_8", slug: "other" }],
    });
    expect((await check(other.fetch, [code])).result).toBe("not_checked");
  });

  test("fails when the runs or the workflows cannot be listed", async () => {
    for (const path of ["/v2/runs", "/v2/workflows", "/v2/me"]) {
      const { fetch } = project({
        ...world,
        answer: (seen) =>
          seen.path === path ? apiError(403, "forbidden", "no") : undefined,
      });
      // biome-ignore lint/performance/noAwaitInLoops: one project after the other
      const error = await rejection(check(fetch, [code]));
      expect(error.code).toBe("forbidden");
    }
  });
});

describe("the options and the key", () => {
  const code = flow(() => Promise.resolve(null));

  test("a key without the names gives the ids, and a key of the whole project no environment", async () => {
    const { check } = await checkWorld(
      {
        runs: [],
        me: { kind: "api_key", permissions: null, project_id: "proj_1" },
      },
      [code]
    );
    expect(check.project).toEqual({ id: "proj_1" });
    expect(check.environment).toBeNull();
  });

  test("a caller in no project is refused", async () => {
    const { fetch } = project({
      runs: [],
      me: { kind: "user", permissions: null },
    });
    const error = await rejection(
      checkDeploy(clientOf(fetch), defineApp({ workflows: [code] }))
    );
    expect(error.code).toBe("strait.invalid_config");
  });

  test("a timeout that is none, an ignored workflow of the app and a value that is no workflow are refused", async () => {
    const { fetch, seen } = project({ runs: [] });
    const client = clientOf(fetch);
    const app = defineApp({ workflows: [code] });
    const wrong = await rejection(
      checkDeploy(client, app, { timeout: "soon" as "1s" })
    );
    expect(wrong).toMatchObject({
      code: "strait.invalid_input",
      field: "timeout",
    });
    const own = await rejection(
      checkDeploy(client, app, { ignoreWorkflows: ["flow"] })
    );
    expect(own).toMatchObject({
      code: "strait.invalid_config",
      field: "ignoreWorkflows",
    });
    const fake = { slug: "flow", kind: "workflow" } as unknown as AnyWorkflow;
    const noWorkflow = await rejection(
      checkDeploy(client, { jobs: [], events: [], workflows: [fake] })
    );
    expect(noWorkflow).toMatchObject({
      code: "strait.invalid_config",
      field: "workflows",
    });
    expect(seen).toEqual([]);
  });
});

describe("steps that changed", () => {
  const two = flow(async (step) => {
    await step.run("a", never);
    await step.run("b", never);
  });

  test("a renamed step breaks, with every saved step it hides", async () => {
    expect(
      await checkOne({ journal: [done("a0"), done("b")] }, two)
    ).toMatchObject({
      result: "breaks",
      mismatch: "step_not_met",
      newSteps: ["a"],
    });
  });

  test("a step of another type breaks with both types", async () => {
    expect(
      await checkOne({ journal: [open("a", "sleep")] }, two)
    ).toMatchObject({
      result: "breaks",
      mismatch: "step_type_changed",
      step: "a",
      savedType: "sleep",
      codeType: "run",
      message: 'The step "a" is saved as sleep and is run in the code.',
    });
  });

  test("a step put inside a parallel branch before a saved one breaks", async () => {
    const before = flow((step) =>
      step.all("both", {
        x: (branch) => branch.run("x1", () => 1),
        y: async (branch) => {
          await branch.run("y1", () => 1);
          await branch.sleep("nap", "1h");
        },
      })
    );
    const run = testWorkflow(before, { input: null });
    await run.drive();
    expect(await checkOne({ journal: run.journal() }, before)).toMatchObject({
      result: "ok",
    });
    const after = flow((step) =>
      step.all("both", {
        x: (branch) => branch.run("x1", never),
        y: async (branch) => {
          await branch.run("new", never);
          await branch.run("y1", never);
          await branch.sleep("nap", "1h");
        },
      })
    );
    expect(await checkOne({ journal: run.journal() }, after)).toMatchObject({
      result: "breaks",
      mismatch: "step_not_met",
      step: "y1",
      unmetSteps: expect.arrayContaining(["y1", "nap"]),
      newSteps: ["new"],
    });
  });

  test("a change behind step.patched fits", async () => {
    const patched = flow(async (step) => {
      if (await step.patched("v2")) {
        await step.run("new", never);
      }
      await step.run("a", never);
      await step.run("b", never);
    });
    expect(
      await checkOne({ journal: [done("a"), done("b")] }, patched)
    ).toMatchObject({ result: "ok" });
  });

  test("a removed marker breaks", async () => {
    const marker: JournalRow = {
      name: "v2",
      type: "patched",
      state: "completed",
    };
    expect(await checkOne({ journal: [done("a"), marker] }, two)).toMatchObject(
      { result: "breaks", step: "v2" }
    );
  });

  test("the third step of one name is named by its number", async () => {
    const found = await checkOne(
      { journal: [done("a"), done("b"), done("b", { counter: 1 })] },
      two
    );
    expect(found.message).toContain('run "b" (number 2 of that name)');
  });
});

describe("waits, retries, children and errors", () => {
  test("open waits of every type fit, and code that waits elsewhere breaks", async () => {
    const child = defineJob(
      { slug: "child", input: z.unknown() },
      async () => null
    );
    const waits: Record<string, Code> = {
      sleep: (step) => step.sleep("w", "1h"),
      sleep_until: (step) => step.sleepUntil("w", new Date(0)),
      wait_for_event: (step) => step.waitForEvent("w", { event: "paid" }),
      invoke: (step) => step.invoke("w", child, null),
      select: (step) => step.select("w", { nap: { sleep: "1h" } }),
    };
    for (const [type, code] of Object.entries(waits)) {
      // biome-ignore lint/performance/noAwaitInLoops: one type after the other
      const fits = await checkOne({ journal: [open("w", type)] }, flow(code));
      expect({ type, result: fits.result }).toEqual({ type, result: "ok" });
      const gone = await checkOne(
        { journal: [open("w", type)] },
        flow((step) => step.run("other", never))
      );
      expect({ type, result: gone.result }).toEqual({ type, result: "breaks" });
    }
  });

  test("a failed try that waits for its next one runs nothing, also when its time came", async () => {
    const code = flow((step) => step.run("a", never));
    for (const retry_in_ms of [0, 60_000]) {
      const row: JournalRow = {
        name: "a",
        type: "run",
        state: "running",
        attempt: 1,
        error: { message: "down" },
        retry_in_ms,
      };
      expect(
        // biome-ignore lint/performance/noAwaitInLoops: one row after the other
        await checkOne({ status: "queued", journal: [row] }, code)
      ).toMatchObject({ result: "ok" });
    }
  });

  test("a failed child and a declared error reach the code as in the real run", async () => {
    const Declined = defineError("card_declined", { retry: false });
    const charge = defineJob(
      { slug: "charge", input: z.unknown(), errors: [Declined] },
      async () => null
    );
    const journal: readonly JournalRow[] = [
      {
        name: "charge",
        type: "invoke",
        state: "failed",
        error: { type: "card_declined", message: "secret-reason" },
        child: { run_id: "run_child", state: "failed" },
      },
      done("refund"),
    ];
    const handles = flow(async (step) => {
      try {
        await step.invoke("charge", charge, null);
      } catch (error) {
        if (!(error instanceof Declined)) {
          throw error;
        }
        await step.run("refund", never);
      }
    });
    expect(await checkOne({ journal }, handles)).toMatchObject({
      result: "ok",
    });
    const lets = flow((step) => step.invoke("charge", charge, null));
    expect(
      await checkOne({ journal: journal.slice(0, 1) }, lets)
    ).toMatchObject({
      result: "breaks",
      mismatch: "run_fails",
      step: "charge",
      code: "card_declined",
      message:
        'The code ends the run with the error card_declined, at the step "charge".',
    });
  });

  test("code that throws names the last saved step it reached, and never the text of the error", async () => {
    const throws = flow(async (step) => {
      await step.run("a", never);
      throw new Error("secret-text");
    });
    const found = await checkOne({ journal: [done("a")] }, throws);
    expect(found).toMatchObject({
      result: "breaks",
      mismatch: "run_fails",
      step: "a",
      code: null,
    });
    expect(JSON.stringify(found)).not.toContain("secret-text");
    const atOnce = flow(() =>
      Promise.reject(new WorkflowError("secret-text", { type: "app.off" }))
    );
    expect(await checkOne({}, atOnce)).toMatchObject({
      step: null,
      code: "app.off",
      message:
        "The code ends the run with the error app.off, before its first saved step.",
    });
  });

  test("an input or a saved result that a new schema refuses breaks the run", async () => {
    const strict = defineWorkflow(
      { slug: "flow", input: z.object({ id: z.number() }) },
      async () => null
    );
    expect(
      await checkOne({ input: { id: "secret-id" } }, strict)
    ).toMatchObject({
      mismatch: "run_fails",
      step: null,
      code: "strait.invalid_input",
    });
    const checked = flow((step) =>
      step.run("a", never, { schema: z.number() })
    );
    expect(await checkOne({ journal: [done("a")] }, checked)).toMatchObject({
      mismatch: "run_fails",
      step: "a",
      code: "strait.invalid_result",
    });
  });

  test("code that fails before its saved steps says so", async () => {
    const strict = defineWorkflow(
      { slug: "flow", input: z.number() },
      async (_input, step) => step.run("a", never)
    );
    const found = await checkOne(
      { input: "secret-id", journal: [done("a")] },
      strict
    );
    expect(found).toMatchObject({ mismatch: "step_not_met", step: "a" });
    expect(found.message).toBe(
      'The code does not reach saved steps of the run: run "a". It ended with the error strait.invalid_input before them.'
    );
  });

  test("a step nobody awaits breaks the run", async () => {
    const lost = flow(async (step) => {
      step.run("a", never);
      await Promise.resolve();
    });
    expect(await checkOne({ journal: [done("a")] }, lost)).toMatchObject({
      result: "breaks",
      mismatch: "run_fails",
      code: "strait.step_not_awaited",
    });
  });
});

describe("groups that this call would decide", () => {
  const saved = [
    done("x1", { branch: "g:0:x" }),
    done("y1", { branch: "g:0:y" }),
  ];
  const race = (last: string) =>
    flow(async (step) => {
      await step.race("g", {
        x: (branch) => branch.run("x1", never),
        y: (branch) => branch.run(last, never),
      });
      await step.run("after", never);
    });

  test("a race whose winner is saved but not decided fits, and sends no save", async () => {
    const { check, seen } = await checkWorld(
      { runs: [{ id: "run_1", slug: "flow", journal: saved }] },
      [race("y1")]
    );
    expect(check.runs[0]?.result).toBe("ok");
    expect(seen.every(({ method }) => method === "GET")).toBe(true);
  });

  test("the same race with a renamed step in the other branch breaks", async () => {
    expect(await checkOne({ journal: saved }, race("y2"))).toMatchObject({
      result: "breaks",
      step: "y1",
    });
  });

  test("a race with a large winner keeps the value in memory", async () => {
    const large = done("x1", { branch: "g:0:x", result: "x".repeat(300_000) });
    expect(await checkOne({ journal: [large] }, race("y1"))).toMatchObject({
      result: "ok",
    });
  });

  test("an all that fails fast on a saved error fits", async () => {
    const all = flow((step) =>
      step.all("g", {
        x: (branch) => branch.run("x1", never),
        y: (branch) => branch.run("y1", never),
      })
    );
    const failed: JournalRow = {
      branch: "g:0:x",
      name: "x1",
      type: "run",
      state: "failed",
      error: { message: "no" },
    };
    expect(await checkOne({ journal: [failed] }, all)).toMatchObject({
      result: "ok",
    });
  });
});

describe("the limit of branches", () => {
  const wide = flow((step) =>
    step.all(
      "wide",
      Array.from(
        { length: 201 },
        () => (branch: Step) => branch.run("a", never)
      )
    )
  );

  test("the limit of the project counts when the key may read it", async () => {
    expect(await checkOne({}, wide, { branchLimit: 500 })).toMatchObject({
      result: "ok",
    });
    expect(await checkOne({}, wide, { branchLimit: 100 })).toMatchObject({
      result: "breaks",
      code: "strait.invalid_step",
    });
  });

  test("without it, more branches than the default are not checked", async () => {
    expect(await checkOne({}, wide)).toMatchObject({
      result: "not_checked",
      reason: "branch_limit",
    });
  });

  test("a mistake of the code that is not about the limit breaks", async () => {
    const wrong = flow((step) => step.run("", never));
    expect(await checkOne({}, wrong)).toMatchObject({
      result: "breaks",
      code: "strait.invalid_step",
    });
  });
});

describe("cleanups", () => {
  const cleaned = (names_: readonly string[]) =>
    flow(async (step) => {
      for (const name of names_) {
        // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
        await step.defer(name, never);
      }
      await step.run("work", never);
    });
  const registered = ["db", "vm"].map(
    (name, index): JournalRow => ({
      name,
      type: "defer",
      state: "completed",
      order: index + 1,
    })
  );

  test("an open run fits in another order of its defers, and breaks without one", async () => {
    expect(
      await checkOne({ journal: registered }, cleaned(["vm", "db"]))
    ).toMatchObject({ result: "ok" });
    expect(
      await checkOne({ journal: registered }, cleaned(["db"]))
    ).toMatchObject({ result: "breaks", step: "vm" });
  });

  const cleanup = async (
    code: ReturnType<typeof flow>,
    journal: readonly JournalRow[] = registered,
    world: Partial<World> = {}
  ) => {
    const { check, seen } = await checkWorld(
      {
        ...world,
        runs: [
          {
            id: "run_clean",
            slug: "flow",
            status: "queued",
            parentRunId: "run_ended",
            triggeredBy: "cleanup",
            input: { id: 1 },
          },
          {
            id: "run_ended",
            slug: "flow",
            status: "failed",
            journal,
          },
        ],
      },
      [code]
    );
    expect(names(check.runs)).toEqual([RunId("run_clean")]);
    expect(seen.map(({ path }) => path)).not.toContain(
      "/v2/runs/run_clean/journal"
    );
    return check.runs[0];
  };

  test("a cleanup run is checked against the run that ended", async () => {
    expect(await cleanup(cleaned(["db", "vm"]))).toMatchObject({
      result: "ok",
    });
    // Strait would skip the cleanup in silence.
    expect(await cleanup(cleaned(["db"]))).toMatchObject({
      result: "breaks",
      mismatch: "step_not_met",
      step: "vm",
    });
    expect(
      await cleanup(
        flow(async (step) => {
          await step.run("new", never);
          await step.defer("db", never);
          await step.defer("vm", never);
        })
      )
    ).toMatchObject({ result: "breaks", unmetSteps: ["db", "vm"] });
    expect(await cleanup(flow((step) => step.run("db", never)))).toMatchObject({
      result: "breaks",
      mismatch: "step_type_changed",
    });
  });

  test("the end of the run that failed does not matter to its cleanups", async () => {
    const failed: JournalRow = {
      name: "work",
      type: "run",
      state: "failed",
      error: { message: "no" },
    };
    expect(
      await cleanup(cleaned(["db", "vm"]), [...registered, failed])
    ).toMatchObject({ result: "ok" });
  });

  test("the code gets the id and the key of the run that ended", async () => {
    const got: unknown[] = [];
    const code = defineWorkflow(
      { slug: "flow" },
      async (input: unknown, step, ctx) => {
        got.push(input, ctx.runId, ctx.idempotencyKey);
        await step.defer("db", never);
        await step.defer("vm", never);
      }
    );
    await cleanup(code as ReturnType<typeof flow>);
    expect(got).toEqual([{ id: 1 }, "run_ended", "run_ended"]);
  });

  test("a cleanup run that names no first run is not checked, though it has no saved steps", async () => {
    const { check } = await checkWorld(
      {
        runs: [
          {
            id: "run_clean",
            slug: "flow",
            status: "scheduled",
            triggeredBy: "cleanup",
          },
        ],
      },
      [cleaned(["db"])]
    );
    expect(check.result).toBe("not_checked");
    expect(check.runs[0]).toMatchObject({ reason: "parent_unknown" });
  });

  test("a cleanup run whose first run cannot be read is not checked", async () => {
    expect(
      await cleanup(cleaned(["db", "vm"]), registered, {
        answer: ({ path }) =>
          path === "/v2/runs/run_ended"
            ? apiError(404, "not_found", "gone")
            : undefined,
      })
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });
});

describe("large values", () => {
  const text = JSON.stringify({ secret: "large-secret" });
  const ref = refOf("values/proj_1/v1", text);
  const row = (): JournalRow => ({
    name: "a",
    type: "run",
    state: "completed",
    result_ref: ref,
  });
  /** Code that hides the error of a value: it would go on without it. */
  const hides = flow(async (step) => {
    try {
      await step.run("a", never);
    } catch {
      // goes on
    }
    await step.run("b", never);
  });

  test("a result and an input kept by reference are read", async () => {
    const got: unknown[] = [];
    const code = flow(async (step, input) => {
      got.push(input, await step.run("a", never));
    });
    const inputRef = refOf("values/proj_1/in", '"large-input"');
    expect(
      await checkOne({ journal: [row()], inputRef }, code, {
        values: new Map([
          ["run_1/v1", text],
          ["run_1/in", '"large-input"'],
        ]),
      })
    ).toMatchObject({ result: "ok" });
    expect(got).toEqual(["large-input", { secret: "large-secret" }]);
  });

  test.each([
    ["is gone", new Map<string, string>()],
    [
      "has other bytes",
      new Map([["run_1/v1", text.replace("large", "other")]]),
    ],
    ["is cut", new Map([["run_1/v1", text.slice(0, 10)]])],
  ])(
    "a value that %s is not checked, also when the code hides the error",
    async (_what, values) => {
      expect(
        await checkOne({ journal: [row()] }, hides, { values })
      ).toMatchObject({ result: "not_checked", reason: "unreadable" });
    }
  );

  test("an input that cannot be read is not checked", async () => {
    expect(
      await checkOne(
        { inputRef: ref },
        flow(() => Promise.resolve(null))
      )
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });
});

describe("a journal of several pages", () => {
  const steps = ["a", "b", "c", "d", "e"];
  const code = flow(async (step) => {
    for (const name of steps) {
      // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
      await step.run(name, never);
    }
  });

  test("is read again until two reads agree", async () => {
    const { check, seen } = await checkWorld(
      {
        pageRows: 2,
        runs: [
          { id: "run_1", slug: "flow", journal: steps.map((s) => done(s)) },
        ],
      },
      [code]
    );
    expect(check.runs[0]).toMatchObject({
      result: "ok",
      message: "The code reaches all 5 saved steps of the run.",
    });
    expect(seen.filter(({ path }) => path.endsWith("/journal"))).toHaveLength(
      6
    );
  });

  /** Pages that a run saves steps between: each read tells of what the last one could not see. */
  const moving = (reads: readonly (readonly JournalRow[])[]) => {
    let read = -1;
    return (seen: { readonly path: string; readonly url: URL }) => {
      if (!seen.path.endsWith("/journal")) {
        return;
      }
      if (seen.url.searchParams.get("after") === null) {
        read += 1;
        return json(200, { steps: [], next: "f".repeat(32) });
      }
      return json(200, { steps: reads[Math.min(read, reads.length - 1)] });
    };
  };

  test("a step saved between two pages is not missed", async () => {
    const journal = [done("a"), done("renamed")];
    // The first read misses the step the new code does not have: alone it would say ok.
    expect(
      await checkOne({}, code, {
        answer: moving([[done("a")], journal, journal]),
      })
    ).toMatchObject({ result: "breaks", step: "renamed" });
  });

  test("a countdown that goes on is no change", async () => {
    const waits = (retry_in_ms: number): JournalRow => ({
      name: "a",
      type: "run",
      state: "running",
      attempt: 1,
      error: { message: "down" },
      retry_in_ms,
    });
    expect(
      await checkOne({}, code, { answer: moving([[waits(900)], [waits(800)]]) })
    ).toMatchObject({ result: "ok" });
  });

  test("a run that saves steps during every read is not checked", async () => {
    const reads = Array.from({ length: 20 }, (_, index) => [
      done("a", { result: index }),
    ]);
    expect(await checkOne({}, code, { answer: moving(reads) })).toMatchObject({
      result: "not_checked",
      reason: "journal_changing",
    });
  });

  test("a journal that gives the same page for ever is not checked", async () => {
    expect(
      await checkOne({}, code, {
        answer: ({ path }) =>
          path.endsWith("/journal")
            ? json(200, { steps: [], next: "a".repeat(32) })
            : undefined,
      })
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });
});

describe("runs that cannot be read", () => {
  const code = flow((step) => step.run("a", never));

  test.each([
    ["/v2/runs/run_1", 403],
    ["/v2/runs/run_1", 404],
    ["/v2/runs/run_1/journal", 500],
  ])(
    "%s with %i is not checked, with the code of the error only",
    async (path, status) => {
      const found = await checkOne({ journal: [done("a")] }, code, {
        answer: (seen) =>
          seen.path === path
            ? apiError(status, "some_code", "quoted-secret")
            : undefined,
      });
      expect(found).toMatchObject({
        result: "not_checked",
        reason: "unreadable",
      });
      expect(found.message).toContain(`some_code (status ${status})`);
      expect(JSON.stringify(found)).not.toContain("quoted-secret");
    }
  );

  test("a step of a type this SDK cannot read is not checked", async () => {
    const odd = { name: "a", type: "run", state: "torn" } as never;
    expect(await checkOne({ journal: [odd] }, code)).toMatchObject({
      result: "not_checked",
      reason: "unreadable",
    });
  });

  test("a step type of a newer server is not checked", async () => {
    expect(
      await checkOne({ journal: [open("a", "new_type")] }, code)
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });

  test("a workflow that the list does not have is not checked", async () => {
    const { check } = await checkWorld(
      {
        runs: [{ id: "run_1", slug: "flow" }],
        answer: ({ path }) =>
          path === "/v2/workflows"
            ? json(200, { data: [], has_more: false })
            : undefined,
      },
      [code],
      { ignoreWorkflows: ["billing"] }
    );
    expect(check).toMatchObject({ result: "not_checked", ignored: 0 });
    expect(check.runs[0]).toMatchObject({
      workflow: null,
      reason: "workflow_unknown",
    });
  });

  test("a run that ended during the check is left out", async () => {
    for (const reads of [0, 1]) {
      let read = 0;
      // biome-ignore lint/performance/noAwaitInLoops: one project after the other
      const { check } = await checkWorld(
        {
          runs: [{ id: "run_1", slug: "flow", journal: [done("gone")] }],
          answer: ({ path }) => {
            if (path !== "/v2/runs/run_1") {
              return;
            }
            read += 1;
            return json(200, {
              id: "run_1",
              kind: "workflow",
              target: { kind: "workflow", id: "wf_flow" },
              project_id: "proj_1",
              status: read > reads ? "completed" : "running",
              parent_run_id: null,
              replay_of_run_id: null,
              schedule_id: null,
              triggered_by: "api",
              created_at: "2026-12-21T00:00:00Z",
            });
          },
        },
        [code]
      );
      expect(check).toMatchObject({ result: "ok", runs: [] });
    }
  });
});

describe("code that does not end", () => {
  test("a promise that never settles is not checked, and does not stop the other runs", async () => {
    let calls = 0;
    const hangs = flow(async (step) => {
      calls += 1;
      if (calls === 1) {
        await new Promise(() => undefined);
      }
      await step.run("a", never);
    });
    const { check } = await checkWorld(
      {
        runs: ["run_1", "run_2"].map((id) => ({
          id,
          slug: "flow",
          journal: [done("a")],
        })),
      },
      [hangs],
      { timeout: 1000 }
    );
    expect(check.result).toBe("not_checked");
    expect(check.runs.map(({ result }) => result).sort()).toEqual([
      "not_checked",
      "ok",
    ]);
    expect(
      check.runs.find(({ result }) => result === "not_checked")
    ).toMatchObject({ reason: "timed_out" });
  });

  test("a hang after every saved step, in one branch of a group, is not checked", async () => {
    const hangs = flow((step) =>
      step.all("g", {
        x: (branch) => branch.run("x1", never),
        y: () => new Promise(() => undefined),
      })
    );
    expect(
      await checkOne(
        { journal: [done("x1", { branch: "g:0:x" })] },
        hangs,
        {},
        { timeout: 50 }
      )
    ).toMatchObject({ result: "not_checked", reason: "timed_out" });
  });
});

describe("a loop that starts its next run", () => {
  test("a run that another run of its workflow started is a run of its own", async () => {
    const loop = flow(async (step, input) => {
      await step.run("work", never);
      await step.run(`next-${String(input)}`, never);
    });
    expect(
      await checkOne(
        {
          input: 7,
          parentRunId: "run_0",
          triggeredBy: "workflow",
          journal: [done("work"), done("next-7")],
        },
        loop
      )
    ).toMatchObject({ result: "ok" });
  });
});

test("no input, result or error text of a run is in the answer", async () => {
  const { check } = await checkWorld(
    {
      runs: [
        {
          id: "run_1",
          slug: "flow",
          input: { card: "planted-1" },
          journal: [
            done("a", { result: "planted-2" }),
            {
              name: "b",
              type: "run",
              state: "failed",
              error: { message: "planted-3", data: { x: "planted-4" } },
            },
          ],
        },
      ],
    },
    [
      flow(async (step, input) => {
        const a = await step.run("a", never);
        await step.run("b", never).catch(() => undefined);
        throw new Error(`planted-5 ${JSON.stringify(input)} ${String(a)}`);
      }),
    ]
  );
  expect(check.result).toBe("breaks");
  expect(JSON.stringify(check)).not.toContain("planted");
});
