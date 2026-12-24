/**
 * SDK-066 against the real gateway: the worker of the packed SDK in a process of its own on Node 22, 24 and
 * 26, Bun and Deno. The server starts the runs. Opt-in, against an empty v2 server; `test/integration/gateway.sh` starts one and
 * runs this file:
 *
 *   STRAIT_TEST_INTEGRATION=1 STRAIT_API_URL=http://localhost:8080 STRAIT_WORKER_ADDR=http://localhost:50051 \
 *     STRAIT_API_KEY=<key> bun test test/integration
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sleep } from "bun";
import type { RunId } from "../../src/index";
import { createClient, JobId } from "../../src/index";
import type { AppProcess, MatrixApp } from "../runtimes/matrix/app";
import { installApp, startProcess } from "../runtimes/matrix/app";
import type { Runtime } from "../runtimes/matrix/runtimes";
import { bun, deno, nodes } from "../runtimes/matrix/runtimes";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";

const client = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });
const RUNTIMES = [...nodes, bun, deno];
const JOBS = ["echo", "slow", "until-canceled"] as const;

type Job = (typeof JOBS)[number];
type Run = Awaited<ReturnType<typeof client.runs.get>>;

const ENDED = new Set(["completed", "failed", "canceled", "dead_letter"]);

const ended = async (runId: RunId): Promise<Run> => {
  const deadline = Date.now() + 30_000;
  let run = await client.runs.get({ path: { run_id: runId } });
  while (!ENDED.has(run.status) && Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: polling the run until it ends
    await sleep(100);
    run = await client.runs.get({ path: { run_id: runId } });
  }
  return run;
};

describe.skipIf(!live)("SDK-066: a worker against the real gateway", () => {
  let app: MatrixApp;
  const jobs = new Map<Job, JobId>();

  beforeAll(async () => {
    app = await installApp();
    for (const slug of JOBS) {
      // biome-ignore lint/performance/noAwaitInLoops: three jobs, one after the other
      const job = await client.jobs.create({
        body: { name: slug, slug, dispatch_mode: "worker", max_attempts: 1 },
      });
      jobs.set(slug, job.id);
    }
  }, 120_000);
  afterAll(() => app.remove());

  const trigger = async (slug: Job, payload: unknown): Promise<RunId> => {
    const run = await client.jobs.trigger({
      path: { job_id: jobs.get(slug) ?? JobId("job_missing") },
      body: { payload },
    });
    if (run.id === undefined) {
      throw new Error(`the trigger of ${slug} started no run`);
    }
    return run.id;
  };

  const declareRuntime = (runtime: Runtime) => {
    describe(runtime.name, () => {
      let worker: AppProcess;
      let stop: () => void = () => undefined;

      beforeAll(async () => {
        if (runtime.command === undefined) {
          throw new Error(
            `${runtime.name} is not installed: ${runtime.missing}`
          );
        }
        worker = startProcess(app, [...runtime.command, "worker.js"], {
          STRAIT_API_KEY: API_KEY,
          STRAIT_API_URL: API_URL,
          STRAIT_WORKER_ADDR: ADDRESS,
          STRAIT_CODE_VERSION: "matrix",
        });
        stop = () => worker.child.kill("SIGKILL");
        await worker.printed("APP connected", 20_000);
      }, 30_000);
      afterAll(() => stop());

      test(`SDK-066 on ${runtime.name}: a run the server starts completes with its output`, async () => {
        const run = await ended(await trigger("echo", { a: 1 }));
        expect(run.status).toBe("completed");
        expect(run.result).toEqual({ echoed: { a: 1 } });
      }, 40_000);

      test(`SDK-066 on ${runtime.name}: a payload of 200 KB comes back whole`, async () => {
        const text = "é".repeat(100_000);
        const run = await ended(await trigger("echo", { text }));
        expect(run.status).toBe("completed");
        expect(run.result).toEqual({ echoed: { text } });
      }, 40_000);

      test(`SDK-066 on ${runtime.name}: a workflow run saves its step and completes`, async () => {
        const { data } = await client.workflows.list();
        const workflow = data?.find(({ slug }) => slug === "double");
        if (workflow === undefined) {
          throw new Error("the worker registered no workflow named double");
        }
        const started = await client.workflows.trigger({
          path: { workflow_id: workflow.id },
          body: { payload: { n: 21 } },
        });
        const run = await ended(started.id);
        expect(run.status).toBe("completed");
        expect(run.result).toEqual({ doubled: 42 });
        expect(worker.output()).toContain("APP step double");
      }, 40_000);

      test(`WFL-149 on ${runtime.name}: a cleanup that fails is tried again, before the next cleanup`, async () => {
        const { data } = await client.workflows.list();
        const workflow = data?.find(({ slug }) => slug === "refund-order");
        if (workflow === undefined) {
          throw new Error("the worker registered no workflow refund-order");
        }
        const started = await client.workflows.trigger({
          path: { workflow_id: workflow.id },
          body: {},
        });
        const run = await ended(started.id);
        expect(run.status).toBe("completed");
        expect(run.result).toBe("ordered");
        await worker.printed(`APP release ${started.id}`, 30_000);
        const cleanups = worker
          .output()
          .split("\n")
          .filter(
            (line) => line.startsWith("APP re") && line.endsWith(started.id)
          );
        expect(cleanups).toEqual([
          `APP refund 1 ${started.id}`,
          `APP refund 2 ${started.id}`,
          `APP release ${started.id}`,
        ]);
      }, 60_000);

      test(`SDK-066 on ${runtime.name}: a canceled run aborts the signal of its call`, async () => {
        const runId = await trigger("until-canceled", {});
        await worker.printed(`APP started ${runId}`, 15_000);
        await client.runs.cancel({ path: { run_id: runId } });
        await worker.printed(`APP aborted ${runId}`, 15_000);
        expect((await ended(runId)).status).toBe("canceled");
      }, 60_000);

      test(`SDK-066 on ${runtime.name}: SIGTERM drains the running job, which completes, and the process exits 0`, async () => {
        const runId = await trigger("slow", {});
        await worker.printed(`APP started ${runId}`, 15_000);
        worker.child.kill("SIGTERM");
        expect(
          await Promise.race([
            worker.exited,
            sleep(15_000).then(() => "still running after 15 s"),
          ])
        ).toBe(0);
        const run = await ended(runId);
        expect(run.status).toBe("completed");
        expect(run.result).toBe("slow done");
      }, 60_000);
    });
  };

  // One worker at a time, so the runs of a runtime can only run on it.
  for (const runtime of RUNTIMES) {
    declareRuntime(runtime);
  }
});
