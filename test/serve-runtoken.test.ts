import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import type { ServeJob } from "../src/serve";
import { createServeHandler } from "../src/serve";

const stubResolved = () => Promise.resolve(undefined);

const buildClient = (token: string, calls: string[]): StraitClientLike => ({
  domainsPromise: {
    sdk: {
      checkpointRun: () => {
        calls.push(`checkpoint:${token}`);
        return Promise.resolve(undefined);
      },
      heartbeatRun: () => {
        calls.push(`heartbeat:${token}`);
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

describe("createServeHandler clientFactory (X-Run-Token)", () => {
  test("clientFactory receives the token from the X-Run-Token header", async () => {
    const calls: string[] = [];
    let observedToken = "";

    const job: ServeJob = {
      slug: "tokened",
      run: async (_payload, ctx) => {
        await ctx.heartbeat();
        await ctx.checkpoint({ stage: "done" });
        return { ok: true };
      },
    };

    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      clientFactory: (token) => {
        observedToken = token;
        return buildClient(token, calls);
      },
    });

    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "run_jwt",
        "x-job-slug": "tokened",
        "x-run-token": "aGVhZGVy.cGF5bG9hZA.c2ln",
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    expect(observedToken).toBe("aGVhZGVy.cGF5bG9hZA.c2ln");
    expect(calls).toContain("heartbeat:aGVhZGVy.cGF5bG9hZA.c2ln");
    expect(calls).toContain("checkpoint:aGVhZGVy.cGF5bG9hZA.c2ln");
  });

  test("falls back to client when X-Run-Token header is absent", async () => {
    const calls: string[] = [];
    const job: ServeJob = {
      slug: "no-token",
      run: async (_p, ctx) => {
        await ctx.heartbeat();
        return { ok: true };
      },
    };

    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      client: buildClient("default", calls),
      clientFactory: (token) => buildClient(token, calls),
    });

    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "run_no_jwt",
        "x-job-slug": "no-token",
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    expect(calls).toEqual(["heartbeat:default"]);
  });
});
