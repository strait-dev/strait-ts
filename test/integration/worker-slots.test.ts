/**
 * Held slots against the real server: a call that ran out of time while its handler runs on keeps its slot, the worker
 * tells Strait at once, and the next calls go to the worker that is free. Opt-in; `test/integration/gateway.sh` starts
 * a server and runs this file.
 */
import { describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { Schema } from "effect";
import type { RunId } from "../../src/index";
import { createClient, defineJob } from "../../src/index";
import { createWorker } from "../../src/worker";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";

const client = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });
const ENDED = new Set(["completed", "failed", "canceled", "dead_letter"]);

const ended = async (runId: RunId) => {
  const deadline = Date.now() + 20_000;
  let run = await client.runs.get({ path: { run_id: runId } });
  while (!ENDED.has(run.status) && Date.now() < deadline) {
    // biome-ignore lint/performance/noAwaitInLoops: polling the run until it ends
    await sleep(50);
    run = await client.runs.get({ path: { run_id: runId } });
  }
  return run;
};

describe.skipIf(!live)("held slots on a real server", () => {
  test("SDK-081: calls go to the free worker while a defineJob handler runs on after its timeout", async () => {
    const slug = "live-stuck";
    const created = await client.jobs.create({
      body: {
        name: slug,
        slug,
        dispatch_mode: "worker",
        max_attempts: 1,
        timeout_secs: 1,
      },
    });
    const release = Promise.withResolvers<void>();
    const ranOn = new Map<string, string>();
    const workerOf = (name: string) =>
      createWorker({
        address: ADDRESS,
        apiKey: API_KEY,
        apiUrl: API_URL,
        name,
        slots: 1,
        // Longer than the test: only what the worker tells at once reaches the server.
        heartbeatInterval: "1m",
        jobs: [
          defineJob(
            { slug, input: Schema.Struct({ stuck: Schema.Boolean }) },
            async (input, ctx) => {
              ranOn.set(ctx.runId, name);
              if (input.stuck) {
                await release.promise;
              }
              return name;
            }
          ),
        ],
      });
    const workers = [workerOf("one"), workerOf("two")];
    const trigger = async (stuck: boolean) => {
      const { id } = await client.jobs.trigger({
        path: { job_id: created.id },
        body: { payload: { stuck } },
      });
      if (id === undefined) {
        throw new Error("the trigger started no run");
      }
      return id;
    };
    try {
      await Promise.all(workers.map((worker) => worker.start()));
      const first = await trigger(true);
      expect((await ended(first)).status).not.toBe("completed");
      const busy = ranOn.get(first);
      const free = busy === "one" ? "two" : "one";
      // The heartbeat follows the result of the call.
      await sleep(200);
      for (let call = 0; call < 6; call += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: one call at a time, so the free worker always has room
        const run = await ended(await trigger(false));
        expect([run.status, run.result]).toEqual(["completed", free]);
      }
    } finally {
      release.resolve();
      await Promise.all(workers.map((worker) => worker.drain()));
      await Promise.all(workers.map((worker) => worker.closed));
    }
  }, 60_000);
});
