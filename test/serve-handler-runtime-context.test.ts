import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import type { ServeJob, ServeRequest } from "../src/serve";
import { createServeHandler } from "../src/serve";

type LogCapture = {
  readonly level: string;
  readonly message: string;
  readonly data?: Record<string, unknown> | undefined;
};

const stubResolved = () => Promise.resolve(undefined);

const makeMockClient = (logs: LogCapture[]): StraitClientLike => ({
  domainsPromise: {
    sdk: {
      checkpointRun: stubResolved,
      heartbeatRun: stubResolved,
      progressRun: stubResolved,
      logRun: ({ body }) => {
        const captured = body as LogCapture;
        logs.push({
          level: captured.level,
          message: captured.message,
          data: captured.data,
        });
        return Promise.resolve(undefined);
      },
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

const postRequest = (
  payload: unknown,
  options: { runId: string; jobSlug: string }
): ServeRequest => ({
  method: "POST",
  url: "/api/strait",
  headers: {
    "content-type": "application/json",
    "x-run-id": options.runId,
    "x-job-slug": options.jobSlug,
  },
  body: JSON.stringify(payload),
});

describe("createServeHandler runtime context", () => {
  test("routes ctx.logger.info through the supplied client", async () => {
    const logs: LogCapture[] = [];
    const client = makeMockClient(logs);

    const job: ServeJob = {
      slug: "log-job",
      run: (_payload, ctx) => {
        ctx.logger.info("hello", { extra: 1 });
        return { ok: true };
      },
    };

    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      client,
    });
    const res = await handler(
      postRequest({}, { jobSlug: "log-job", runId: "run_42" })
    );

    expect(res.status).toBe(200);

    // logger.info is fire-and-forget; wait one microtask + one macrotask
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: "info",
      message: "hello",
      data: { extra: 1 },
    });
  });

  test("exposes state and memory namespaces when client is provided", async () => {
    const logs: LogCapture[] = [];
    const client = makeMockClient(logs);

    let capturedState: unknown;
    let capturedMemory: unknown;
    const job: ServeJob = {
      slug: "namespace-job",
      run: (_payload, ctx) => {
        capturedState = ctx.state;
        capturedMemory = ctx.memory;
        return { ok: true };
      },
    };

    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      client,
    });
    const res = await handler(
      postRequest({}, { jobSlug: "namespace-job", runId: "run_ns" })
    );

    expect(res.status).toBe(200);
    expect(capturedState).toBeDefined();
    expect(capturedMemory).toBeDefined();
  });

  test("falls back to the silent stub when no client is provided", async () => {
    const job: ServeJob = {
      slug: "silent-job",
      run: async (_payload, ctx) => {
        ctx.logger.info("never recorded");
        await ctx.checkpoint({ stage: "done" });
        await ctx.reportProgress(50, "halfway");
        await ctx.heartbeat();
        return { ok: true };
      },
    };

    const handler = createServeHandler({ jobs: [job], signingSecret: false });
    const res = await handler(
      postRequest({}, { jobSlug: "silent-job", runId: "run_x" })
    );

    expect(res.status).toBe(200);
  });
});
