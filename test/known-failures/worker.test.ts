/**
 * Bugs of the worker that are not fixed yet. See `test/support/known-failure.ts`.
 */
import { describe, expect } from "bun:test";
import { join } from "node:path";
import { create } from "@bufbuild/protobuf";
import { sleep, spawn } from "bun";
import type { WorkerHandle, WorkerJob } from "../../src/worker";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../../src/worker/_generated/worker/v1/worker_pb";
import { knownFailure } from "../support/known-failure";
import type { FakeGateway } from "../worker/fake-gateway";
import { goldenServer, makeFakeGateway, server } from "../worker/fake-gateway";

const make = (gateway: FakeGateway, jobs: readonly WorkerJob[] = []) =>
  createWorker({
    apiKey: "sk_test_worker",
    transport: gateway.transport,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelayMs: 5, maxDelayMs: 5, jitter: 0 },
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
    env: { PATH: process.env.PATH, STRAIT_API_KEY: "sk_test_worker" },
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
  knownFailure(
    "worker-silent-connect",
    "a worker that cannot connect prints the address and why",
    {
      observe: () => printedBy("no-gateway"),
      today: (printed) => expect(printed).toBe(""),
      wanted: (printed) => expect(printed).toContain("127.0.0.1:1"),
    }
  );

  knownFailure(
    "worker-silent-job",
    "a job that throws prints its run, slug and error",
    {
      observe: () => printedBy("job-throws"),
      today: (printed) => expect(printed).toBe(""),
      wanted: (printed) => {
        expect(printed).toContain("send-receipt");
        expect(printed).toContain("run_01h455vb4pex5vsknk084sn02q");
        expect(printed).toContain("the printer is on fire");
      },
    }
  );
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
  knownFailure("worker-start-stopped", "rejects when stop() came first", {
    observe: () => endedEarly((worker) => worker.stop(), false),
    today: (seen) =>
      expect(seen).toEqual({ start: "resolved", end: "resolved" }),
    wanted: (seen) =>
      expect(seen).toEqual({ start: "rejected", end: "resolved" }),
  });

  knownFailure("worker-start-drained", "rejects when drain() came first", {
    observe: () => endedEarly((worker) => worker.drain(), true),
    today: (seen) =>
      expect(seen).toEqual({ start: "resolved", end: "resolved" }),
    wanted: (seen) =>
      expect(seen).toEqual({ start: "rejected", end: "resolved" }),
  });

  knownFailure(
    "worker-drain-hangs",
    "drain() ends though the gateway never accepted the registration",
    {
      observe: () => endedEarly((worker) => worker.drain(), false),
      today: (seen) => expect(seen.end).toBe("still waiting"),
      wanted: (seen) => expect(seen.end).toBe("resolved"),
    }
  );
});

describe("the output of a job on a worker is what serve() and testJob make of it", () => {
  knownFailure("output-date", "a Date is its ISO string", {
    observe: () => outputOnWorker({ at: new Date(0) }),
    today: (seen) =>
      expect(seen).toMatchObject({ status: "failed", type: "strait.not_json" }),
    wanted: (seen) =>
      expect(seen).toMatchObject({
        status: "success",
        json: '{"at":"1970-01-01T00:00:00.000Z"}',
      }),
  });

  knownFailure("output-undefined", "a field that is undefined is left out", {
    observe: () => outputOnWorker({ note: undefined, id: 1 }),
    today: (seen) =>
      expect(seen).toMatchObject({ status: "failed", type: "strait.not_json" }),
    wanted: (seen) =>
      expect(seen).toMatchObject({ status: "success", json: '{"id":1}' }),
  });
});
