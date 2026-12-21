import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { createWorker } from "../src/worker";
import type {
  TaskAssignment,
  TaskResult,
  WorkerRegistration,
} from "../src/worker/types";
import { createFakeTransport } from "./worker-fake-transport";

const stubResolved = () => Promise.resolve(undefined);

const buildClient = (calls: string[]): StraitClientLike => ({
  domainsPromise: {
    sdk: {
      checkpointRun: () => {
        calls.push("checkpoint");
        return Promise.resolve(undefined);
      },
      heartbeatRun: () => {
        calls.push("heartbeat");
        return Promise.resolve(undefined);
      },
      progressRun: stubResolved,
      logRun: stubResolved,
      usageRun: stubResolved,
      toolCallRun: stubResolved,
      outputRun: stubResolved,
      waitForEventRun: stubResolved,
      spawnRun: stubResolved,
      continueRun: stubResolved,
      annotateRun: stubResolved,
      completeRun: stubResolved,
      failRun: stubResolved,
      stateRun: stubResolved,
      getStateByRunId: stubResolved,
      getStateByRunIdAndKey: stubResolved,
      deleteState: stubResolved,
      streamRun: stubResolved,
      memoryRun: stubResolved,
      getMemory: stubResolved,
      getMemoryByRunIdAndKey: stubResolved,
      deleteMemory: stubResolved,
    },
  },
});

const makeJwtForRun = (runId: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url"
  );
  const body = Buffer.from(JSON.stringify({ run_id: runId })).toString(
    "base64url"
  );
  return `${header}.${body}.sig`;
};

const makeAssignment = (overrides: Partial<TaskAssignment>): TaskAssignment => {
  const runId = overrides.runId ?? "run_1";
  return {
    runId,
    jobSlug: "echo",
    queue: "default",
    payloadJson: new TextEncoder().encode(JSON.stringify({ hello: "world" })),
    timeoutSecs: 30,
    runTokenJwt: makeJwtForRun(runId),
    hmacSignature: "sig",
    hmacTimestamp: "0",
    metadata: {},
    assignmentId: "asn_default",
    attempt: 1,
    ...overrides,
  };
};

const decodeOutput = (bytes?: Uint8Array): unknown =>
  bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;

describe("createWorker — lifecycle", () => {
  test("registers, dispatches an assignment, and reports the result", async () => {
    const fake = createFakeTransport();
    const calls: string[] = [];

    let observedToken = "";
    const echoJob = {
      slug: "echo",
      run: (payload: unknown) => ({ echoed: payload }),
    };

    const worker = createWorker({
      workerId: "wkr_1",
      name: "test-worker",
      queues: ["default"],
      slotsTotal: 4,
      jobs: [echoJob],
      transportFactory: () => fake.transport,
      clientFactory: (jwt) => {
        observedToken = jwt;
        return buildClient(calls);
      },
      heartbeatIntervalMs: null,
    });

    await worker.start();
    // give the loop time to register
    await new Promise((r) => setTimeout(r, 5));

    expect(fake.sent[0]?.kind).toBe("registration");
    const registration = fake.sent[0]?.value as WorkerRegistration;
    expect(registration.workerId).toBe("wkr_1");
    expect(registration.jobSlugs).toEqual(["echo"]);
    expect(registration.slotsTotal).toBe(4);
    expect(registration.slotsAvailable).toBe(4);

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({ runId: "run_42" }),
    });

    await new Promise((r) => setTimeout(r, 20));

    const resultMessage = fake.sent.find((m) => m.kind === "task_result");
    expect(resultMessage).toBeDefined();
    const result = resultMessage?.value as TaskResult;
    expect(result.runId).toBe("run_42");
    expect(result.status).toBe("success");
    expect(decodeOutput(result.outputJson)).toEqual({
      echoed: { hello: "world" },
    });
    // The result echoes the server-assigned correlation fields.
    expect(result.assignmentId).toBe("asn_default");
    expect(result.attempt).toBe(1);
    expect(observedToken).toBe(makeJwtForRun("run_42"));

    await worker.stop();
  });

  test("CancelTask aborts the matching in-flight task", async () => {
    const fake = createFakeTransport();

    let aborted = false;
    const slowJob = {
      slug: "slow",
      run: async (_payload: unknown, ctx: { signal: AbortSignal }) =>
        new Promise<unknown>((resolve, reject) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
          setTimeout(() => resolve({ done: true }), 5000);
        }),
    };

    const worker = createWorker({
      workerId: "wkr_cancel",
      name: "cancel-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [slowJob],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient([]),
      heartbeatIntervalMs: null,
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({ runId: "run_slow", jobSlug: "slow" }),
    });

    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "cancel_task",
      value: { runId: "run_slow", reason: "user requested" },
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(aborted).toBe(true);

    await worker.stop();
  });

  test("reports failed status when the job handler throws", async () => {
    const fake = createFakeTransport();

    const failingJob = {
      slug: "boom",
      run: () => {
        throw new Error("kaboom");
      },
    };

    const worker = createWorker({
      workerId: "wkr_fail",
      name: "fail-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [failingJob],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient([]),
      heartbeatIntervalMs: null,
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({
        runId: "run_boom",
        jobSlug: "boom",
        assignmentId: "asn_boom",
        attempt: 2,
      }),
    });

    await new Promise((r) => setTimeout(r, 20));

    const result = fake.sent.find((m) => m.kind === "task_result")
      ?.value as TaskResult;
    expect(result.status).toBe("failed");
    // Wire payload is sanitized; raw cause is surfaced via `onError`
    // (see test/worker-onerror.test.ts).
    expect(result.errorMessage).toBe("task execution failed");
    // Correlation fields are echoed on the failure path too.
    expect(result.assignmentId).toBe("asn_boom");
    expect(result.attempt).toBe(2);

    await worker.stop();
  });

  test("reconnects with backoff after the stream ends", async () => {
    const transports = [createFakeTransport(), createFakeTransport()];
    let factoryCalls = 0;
    const reconnects: Array<{ attempt: number; delay: number }> = [];

    const worker = createWorker({
      workerId: "wkr_recon",
      name: "recon-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [{ slug: "noop", run: () => ({}) }],
      transportFactory: () => {
        // biome-ignore lint/style/noIncrementDecrement: counter in an expression
        const next = transports[factoryCalls++];
        if (!next) {
          throw new Error("no more transports");
        }
        return next.transport;
      },
      clientFactory: () => buildClient([]),
      heartbeatIntervalMs: null,
      sleep: () => Promise.resolve(),
      onReconnect: (attempt, delay) => {
        reconnects.push({ attempt, delay });
      },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    expect(transports[0]?.sent[0]?.kind).toBe("registration");

    transports[0]?.endStream();
    await new Promise((r) => setTimeout(r, 20));

    expect(reconnects.length).toBeGreaterThanOrEqual(1);
    expect(reconnects[0]?.attempt).toBe(0);
    expect(transports[1]?.sent[0]?.kind).toBe("registration");

    await worker.stop();
  });
});
