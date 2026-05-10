import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { createServeHandler, type ServeJob } from "../src/serve";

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

describe("createServeHandler clientFactory (run_token_jwt)", () => {
  test("clientFactory receives the token from the webhook body", async () => {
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
      clientFactory: (token) => {
        observedToken = token;
        return buildClient(token, calls);
      },
    });

    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        job_slug: "tokened",
        run_id: "run_jwt",
        payload: {},
        run_token_jwt: "jwt-abc",
      }),
    });

    expect(res.status).toBe(200);
    expect(observedToken).toBe("jwt-abc");
    expect(calls).toContain("heartbeat:jwt-abc");
    expect(calls).toContain("checkpoint:jwt-abc");
  });

  test("falls back to client when run_token_jwt is absent", async () => {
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
      client: buildClient("default", calls),
      clientFactory: (token) => buildClient(token, calls),
    });

    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        job_slug: "no-token",
        run_id: "run_no_jwt",
        payload: {},
      }),
    });

    expect(res.status).toBe(200);
    expect(calls).toEqual(["heartbeat:default"]);
  });
});
