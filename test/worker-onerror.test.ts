import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import type { ErrorContext } from "../src/errors";
import { createWorker } from "../src/worker";
import type { TaskAssignment, TaskResult } from "../src/worker/types";
import { createFakeTransport } from "./worker-fake-transport";

const stubResolved = () => Promise.resolve(undefined);

const buildClient = (): StraitClientLike => ({
  domainsPromise: {
    sdk: {
      checkpointRun: stubResolved,
      heartbeatRun: stubResolved,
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
  const runId = overrides.runId ?? "run_secret";
  return {
    runId,
    jobSlug: "secret",
    queue: "default",
    payloadJson: new TextEncoder().encode(JSON.stringify({})),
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

describe("createWorker — onError", () => {
  test("execution failure: wire is sanitized, onError receives raw cause + context", async () => {
    const fake = createFakeTransport();
    const captured: Array<{ error: unknown; ctx: ErrorContext }> = [];

    const secretJob = {
      slug: "secret",
      run: () => {
        throw new Error("SECRET_42");
      },
    };

    const worker = createWorker({
      workerId: "wkr_err",
      name: "err-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [secretJob],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      onError: (error, ctx) => captured.push({ error, ctx }),
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({ runId: "run_secret", jobSlug: "secret" }),
    });

    await new Promise((r) => setTimeout(r, 20));

    const wire = fake.sent.find((m) => m.kind === "task_result")
      ?.value as TaskResult;
    expect(wire.status).toBe("failed");
    expect(wire.errorMessage).toBe("task execution failed");
    expect(wire.errorMessage).not.toContain("SECRET_42");

    expect(captured.length).toBe(1);
    expect(captured[0]?.error).toBeInstanceOf(Error);
    expect((captured[0]?.error as Error | undefined)?.message).toBe(
      "SECRET_42"
    );
    expect(captured[0]?.ctx).toEqual({
      source: "worker",
      phase: "execution",
      runId: "run_secret",
      jobSlug: "secret",
      attempt: 1,
    });

    await worker.stop();
  });

  test("preflight failure (unknown job slug): wire carries the reason, onError fires with preflight phase", async () => {
    const fake = createFakeTransport();
    const captured: Array<{ error: unknown; ctx: ErrorContext }> = [];

    const worker = createWorker({
      workerId: "wkr_pre",
      name: "pre-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [{ slug: "registered", run: () => ({}) }],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      onError: (error, ctx) => captured.push({ error, ctx }),
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({
        runId: "run_unknown",
        jobSlug: "not-registered",
      }),
    });

    await new Promise((r) => setTimeout(r, 20));

    const wire = fake.sent.find((m) => m.kind === "task_result")
      ?.value as TaskResult;
    expect(wire.status).toBe("failed");
    expect(wire.errorMessage).toContain("not-registered");

    expect(captured.length).toBe(1);
    expect(captured[0]?.ctx.phase).toBe("preflight");
    expect(captured[0]?.ctx.runId).toBe("run_unknown");
    expect(captured[0]?.ctx.jobSlug).toBe("not-registered");

    await worker.stop();
  });

  test("onError throwing does not break dispatch", async () => {
    const fake = createFakeTransport();

    const worker = createWorker({
      workerId: "wkr_safe",
      name: "safe-worker",
      queues: ["default"],
      slotsTotal: 1,
      jobs: [
        {
          slug: "boom",
          run: () => {
            throw new Error("boom");
          },
        },
      ],
      transportFactory: () => fake.transport,
      clientFactory: () => buildClient(),
      heartbeatIntervalMs: null,
      onError: () => {
        throw new Error("onError itself blew up");
      },
    });

    await worker.start();
    await new Promise((r) => setTimeout(r, 5));

    fake.push({
      kind: "task_assignment",
      value: makeAssignment({ runId: "run_safe", jobSlug: "boom" }),
    });

    await new Promise((r) => setTimeout(r, 20));

    const wire = fake.sent.find((m) => m.kind === "task_result")
      ?.value as TaskResult;
    expect(wire.status).toBe("failed");
    expect(wire.errorMessage).toBe("task execution failed");

    await worker.stop();
  });
});
