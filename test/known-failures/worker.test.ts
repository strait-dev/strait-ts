/**
 * Bugs of the worker that were in `test/known-failures.json` and are fixed: one ordinary test for each id.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { create } from "@bufbuild/protobuf";
import { sleep, spawn } from "bun";
import type { WorkerHandle, WorkerJob } from "../../src/worker";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../../src/worker/_generated/worker/v1/worker_pb";
import type { FakeGateway } from "../worker/fake-gateway";
import { goldenServer, makeFakeGateway, server } from "../worker/fake-gateway";

const make = (gateway: FakeGateway, jobs: readonly WorkerJob[] = []) =>
  createWorker({
    apiKey: "sk_test_worker",
    transport: gateway.transport,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelay: 5, maxDelay: 5, jitter: 0 },
    jobs,
  });

const outcome = (promise: Promise<unknown>, ms = 800): Promise<string> =>
  Promise.race([
    promise.then(
      () => "resolved",
      () => "rejected"
    ),
    sleep(ms).then(() => "still waiting"),
  ]);

/** What the worker answers for a job that returns `output`. */
const outputOnWorker = async (output: unknown) => {
  const gateway = makeFakeGateway();
  const worker = make(gateway, [{ slug: "send-receipt", run: () => output }]);
  const starting = worker.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect();
  await starting;
  const golden = goldenServer("task_assignment_job").payload
    .value as TaskAssignment;
  stream.send(
    server({
      payload: {
        case: "taskAssignment",
        value: create(TaskAssignmentSchema, {
          ...golden,
          hmacSignature: "",
          hmacTimestamp: "",
        }),
      },
    })
  );
  const result = await stream.next("taskResult");
  await worker.stop();
  return {
    status: result.status,
    json: new TextDecoder().decode(result.outputJson),
    type: result.declaredError?.type,
  };
};

/** Everything a worker process of its own prints, on both outputs, until it exits. */
const printedBy = async (scenario: "no-gateway" | "job-throws") => {
  const child = spawn({
    cmd: [
      process.execPath,
      join(import.meta.dir, "worker-process.ts"),
      scenario,
    ],
    env: {
      PATH: process.env.PATH,
      STRAIT_API_KEY: "sk_test_worker",
      STRAIT_API_URL: "http://127.0.0.1:1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0 || !out.includes("scenario done")) {
    throw new Error(`the worker process failed with ${code}: ${out}${err}`);
  }
  return `${out}${err}`.replace("scenario done\n", "");
};

describe("a worker says what goes wrong", () => {
  test("[worker-silent-connect] a worker that cannot connect prints the address and why", async () => {
    const printed = await printedBy("no-gateway");
    expect(printed).toContain("127.0.0.1:1");
    expect(printed).toContain("the connection was refused");
  });

  test("[worker-silent-job] a job that throws prints its run, slug and error", async () => {
    const printed = await printedBy("job-throws");
    expect(printed).toContain("send-receipt");
    expect(printed).toContain("run_01h455vb4pex5vsknk084sn02q");
    expect(printed).toContain("the printer is on fire");
    // The stack leads to the job.
    expect(printed).toContain("worker-process.ts");
  });
});

/** Starts a worker on a gateway that never accepts it, ends it, and says how `start()` and the end went. */
const endedEarly = async (
  end: (worker: WorkerHandle) => Promise<void>,
  gatewayRefuses: boolean
) => {
  const gateway = makeFakeGateway();
  const worker = make(gateway);
  const starting = outcome(worker.start());
  const stream = await gateway.nextStream();
  if (gatewayRefuses) {
    // Every stream ends at once, as with a gateway that restarts.
    stream.end();
  }
  const ending = outcome(end(worker));
  const seen = { start: await starting, end: await ending };
  await worker.stop();
  return seen;
};

describe("start() of a worker that never connected", () => {
  test("[worker-start-stopped] rejects when stop() came first", async () => {
    expect(await endedEarly((worker) => worker.stop(), false)).toEqual({
      start: "rejected",
      end: "resolved",
    });
  });

  test("[worker-start-drained] rejects when drain() came first", async () => {
    expect(await endedEarly((worker) => worker.drain(), true)).toEqual({
      start: "rejected",
      end: "resolved",
    });
  });

  test("[worker-drain-hangs] drain() ends though the gateway never accepted the registration", async () => {
    const seen = await endedEarly((worker) => worker.drain(), false);
    expect(seen.end).toBe("resolved");
  });
});

describe("the output of a job on a worker is what serve() and testJob make of it", () => {
  test("[output-date] a Date is its ISO string", async () => {
    expect(await outputOnWorker({ at: new Date(0) })).toMatchObject({
      status: "success",
      json: '{"at":"1970-01-01T00:00:00.000Z"}',
    });
  });

  test("[output-undefined] a field that is undefined is left out", async () => {
    expect(await outputOnWorker({ note: undefined, id: 1 })).toMatchObject({
      status: "success",
      json: '{"id":1}',
    });
  });
});
