/**
 * `checkDeploy` against the real server: runs that a worker with the old code left open, checked on new code with a key
 * that only reads. Opt-in, against an empty v2 server; `test/integration/gateway.sh` starts one and runs this file.
 *
 * It must find a planted change that breaks runs, pass one that is safe, run no code of a step and send no write. At the
 * end a worker with the breaking code takes a run, and the server says of it what the check said.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { z } from "zod";
import type { FetchLike, RunId, Step } from "../../src/index";
import {
  checkDeploy,
  createClient,
  defineApp,
  defineEvent,
  defineWorkflow,
} from "../../src/index";
import { testWorkflow } from "../../src/testing/index";
import { createWorker } from "../../src/worker/index";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";

const admin = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });
const approved = defineEvent("check.{id}.approved", z.object({}));
const VERSION = "check-deploy-1";
/** Over the inline limit of a result and over the one of an input. */
const LARGE = 300_000;

const Input = z.object({
  id: z.string(),
  /** Holds the step `hold` until the test ends, so the run stays `running`. */
  hold: z.boolean().optional(),
  /** Steps with 30 KB each: 40 of them are more than one page of a journal. */
  parts: z.number().optional(),
  text: z.string().optional(),
});
type Input = z.infer<typeof Input>;

/** What ran, by step: the old code counts here, and the new code must not. */
const ran: string[] = [];
let release: () => void = () => undefined;
const held = new Promise<void>((resolve) => {
  release = resolve;
});

/** The order workflow. `charge` is the name of its first step, `extra` a step that only new code has at its end. */
const order = (
  code: string,
  { charge = "charge", extra = false, undo = true } = {}
) => {
  const did = <T>(name: string, value: T): T => {
    ran.push(`${code}:${name}`);
    return value;
  };
  return defineWorkflow(
    { slug: "check-order", input: Input },
    async (input: Input, step: Step) => {
      if (undo) {
        await step.defer("undo", () => did("undo", undefined));
      }
      await step.run(charge, () => did("charge", { planted: "result" }));
      const large = await step.run("large", () =>
        did("large", "x".repeat(LARGE))
      );
      if (large.length !== LARGE) {
        throw new Error("the large value is not whole");
      }
      for (let part = 0; part < (input.parts ?? 0); part += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: steps of one branch run one after the other
        await step.run("part", () => did("part", "p".repeat(30_000)));
      }
      if (input.hold === true) {
        await step.run("hold", () => held);
      }
      await step.all("both", {
        ship: (branch) => branch.run("ship", () => did("ship", 1)),
        child: (branch) => branch.invoke("child", nap, null, { timeout: "1h" }),
        approved: (branch) =>
          branch.waitForEvent("approved", approved({ id: input.id })),
      });
      if (extra) {
        await step.run("extra", () => did("extra", 1));
      }
    }
  );
};

/** A child of the order, which sleeps. */
const nap = defineWorkflow(
  { slug: "check-nap" },
  async (_input: null, step) => {
    await step.sleep("nap", "1h");
  }
);

const workerWith = (workflow: ReturnType<typeof order>) =>
  createWorker({
    apiKey: API_KEY,
    apiUrl: API_URL,
    address: ADDRESS,
    codeVersion: VERSION,
    workflows: [workflow, nap],
    slots: 8,
    drainTimeout: "1s",
  });

/** Waits for something of a run, and says how the run stands when it does not come. */
const until = async (
  what: string,
  isTrue: () => Promise<boolean>,
  state: () => Promise<unknown> = () => Promise.resolve("")
) => {
  const deadline = Date.now() + 30_000;
  // biome-ignore lint/performance/noAwaitInLoops: polling until it is so
  while (!(await isTrue())) {
    if (Date.now() > deadline) {
      throw new Error(`not in 30 s: ${what} ${JSON.stringify(await state())}`);
    }
    await sleep(100);
  }
};

const runOf = (runId: RunId) => admin.runs.get({ path: { run_id: runId } });
const stateOf = async (runId: RunId) => {
  const { status, error, failure_reason } = await runOf(runId);
  const { steps } = await admin.runs.getJournal({ path: { run_id: runId } });
  const names = steps?.map((step) => `${step.name} ${step.state}`);
  return { status, error, failure_reason, names };
};
const hasStep = async (runId: RunId, name: string) => {
  const { data } = await admin.runs.listSteps({
    path: { run_id: runId },
    query: { limit: "100" },
  });
  return data?.some((step) => step.step_ref === name) ?? false;
};

describe.skipIf(!live)("checkDeploy against the real server", () => {
  const runs = new Map<string, RunId>();
  const requests: string[] = [];
  let readOnly: ReturnType<typeof createClient>;
  let stopOld: () => Promise<unknown> = () => Promise.resolve();

  const id = (name: string): RunId => {
    const runId = runs.get(name);
    if (runId === undefined) {
      throw new Error(`no run ${name}`);
    }
    return runId;
  };

  beforeAll(async () => {
    const worker = workerWith(order("old"));
    stopOld = () => worker.stop();
    await worker.start();
    const start = async (name: string, input: Partial<Input> = {}) => {
      const run = await admin.trigger(order("caller"), { id: name, ...input });
      runs.set(name, run.id);
    };
    await until("the workflow is registered", async () => {
      const { data } = await admin.workflows.list();
      return data?.some(({ slug }) => slug === "check-order") ?? false;
    });
    await Promise.all([
      start("waiting"),
      start("paused"),
      start("canceled"),
      start("pages", { parts: 40 }),
      start("input", { text: "planted-input".repeat(30_000) }),
      start("running", { hold: true }),
    ]);
    await Promise.all(
      ["waiting", "paused", "canceled", "pages", "input"].map((name) =>
        until(
          `${name} waits for its event`,
          () => hasStep(id(name), "approved"),
          () => stateOf(id(name))
        )
      )
    );
    await until("a run holds", async () => {
      const run = await runOf(id("running"));
      return run.status === "running" && (await hasStep(run.id, "large"));
    });
    await admin.runs.pause({ path: { run_id: id("paused") } });

    const me = await admin.rbac.getMe();
    const key = await admin.apiKeys.create({
      body: {
        name: "check-deploy",
        scopes: ["runs:read", "workflows:read"],
        ...(me.project_id === undefined ? {} : { project_id: me.project_id }),
        expires_in_days: 1,
      },
    });
    const fetch: FetchLike = (url, init) => {
      const request = new Request(url, init);
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return globalThis.fetch(request);
    };
    readOnly = createClient({ apiUrl: API_URL, apiKey: key.key, fetch });
  }, 120_000);

  afterAll(async () => {
    release();
    await stopOld();
  });

  const check = async (workflow: ReturnType<typeof order>) => {
    const before = ran.length;
    const found = await checkDeploy(
      readOnly,
      defineApp({ workflows: [workflow, nap] })
    );
    expect(ran.slice(before)).toEqual([]);
    expect(requests.filter((request) => !request.startsWith("GET "))).toEqual(
      []
    );
    expect(JSON.stringify(found)).not.toContain("planted");
    return {
      ...found,
      of: (name: string) => found.runs.find(({ runId }) => runId === id(name)),
    };
  };

  test("the key only reads", async () => {
    const error = await readOnly.runs
      .cancel({ path: { run_id: id("waiting") } })
      .catch((refused: unknown) => refused);
    expect(error).toMatchObject({ status: 403 });
    requests.length = 0;
  });

  test("a safe change passes in every run: open, of several pages, with large values, and a child", async () => {
    const found = await check(order("new", { extra: true }));
    expect(
      found.runs.filter(({ result }) => result !== "ok").map(String)
    ).toEqual([]);
    expect(found.result).toBe("ok");
    const statuses = new Set(found.runs.map(({ status }) => status));
    expect([...statuses].sort()).toEqual(["paused", "running", "waiting"]);
    expect(found.of("pages")?.message).toContain("saved steps");
    expect(
      found.runs.filter(({ workflow }) => workflow === "check-nap")
    ).toHaveLength(5);
    expect(found.project.id).not.toBe("");
    expect(found.of("waiting")).toMatchObject({ codeVersion: VERSION });
  }, 60_000);

  test("a planted change breaks every run of the order, with its step", async () => {
    const found = await check(order("new", { charge: "charge-v2" }));
    expect(found.result).toBe("breaks");
    for (const name of ["waiting", "paused", "pages", "input", "running"]) {
      expect(found.of(name)).toMatchObject({
        result: "breaks",
        mismatch: "step_not_met",
        newSteps: ["charge-v2"],
        unmetSteps: expect.arrayContaining(["charge", "large"]),
      });
    }
    expect(
      found.runs
        .filter(({ workflow }) => workflow === "check-nap")
        .every(({ result }) => result === "ok")
    ).toBe(true);
  }, 60_000);

  test("a workflow that the app does not have is not checked, and so not safe", async () => {
    const found = await checkDeploy(
      readOnly,
      defineApp({ workflows: [order("new")] })
    );
    expect(found.result).toBe("not_checked");
    const ignoring = await checkDeploy(
      readOnly,
      defineApp({ workflows: [order("new")] }),
      { ignoreWorkflows: ["check-nap"] }
    );
    expect(ignoring).toMatchObject({ result: "ok", ignored: 5 });
  }, 60_000);

  test("testWorkflow.fromRun says the same of one run", async () => {
    const of = { client: readOnly, runId: id("waiting") };
    expect(
      await testWorkflow.fromRun(order("new", { extra: true }), of)
    ).toMatchObject({ result: "ok" });
    expect(
      await testWorkflow.fromRun(order("new", { undo: false }), of)
    ).toMatchObject({ result: "breaks", step: "undo" });
  }, 60_000);

  test("queued runs and a queued cleanup are checked, and the server agrees about the breaking code", async () => {
    release();
    await until("the held run waits", () => hasStep(id("running"), "approved"));
    await stopOld();
    const queued = await admin.trigger(order("caller"), { id: "queued" });
    runs.set("queued", queued.id);
    await admin.runs.cancel({ path: { run_id: id("canceled") } });
    let cleanup: string | undefined;
    await until("the cleanup run is there", async () => {
      const page = await admin.runs.list({
        query: { kind: "workflow", triggered_by: "cleanup" },
      });
      cleanup = page.data?.[0]?.id;
      return cleanup !== undefined;
    });

    const safe = await check(order("new", { extra: true }));
    expect(safe.of("queued")).toMatchObject({ result: "ok" });
    // Strait does not say yet which run a cleanup run belongs to, so it never counts as safe.
    expect(safe.result).toBe("not_checked");
    expect(safe.runs.filter(({ result }) => result !== "ok")).toMatchObject([
      { runId: cleanup, reason: "parent_unknown" },
    ]);

    // The worker says it has the same version, as a deploy that forgot to change it.
    const worker = workerWith(order("new", { charge: "charge-v2" }));
    try {
      await worker.start();
      await admin.sendEvent(approved({ id: "waiting" }), {});
      await until("the run ended", async () =>
        ["dead_letter", "failed"].includes((await runOf(id("waiting"))).status)
      );
      expect((await runOf(id("waiting"))).failure_reason).toBe("code_changed");
    } finally {
      await worker.stop();
    }
  }, 120_000);
});
