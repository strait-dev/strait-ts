/**
 * The way of a new app on a worker against the real server: `register` and the worker take the signing secret of the
 * environment, a run is triggered with its types, and a loop over its messages ends with its output. Opt-in;
 * `test/integration/gateway.sh` starts a server and runs this file.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Schema } from "effect";
import type { RunMessage } from "../../src/index";
import { createClient, defineApp, defineJob, register } from "../../src/index";
import { createWorker } from "../../src/worker";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";

const client = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });

describe.skipIf(!live)("the messages of a run on a real server", () => {
  const before = process.env.STRAIT_SIGNING_SECRET;
  beforeAll(() => {
    process.env.STRAIT_SIGNING_SECRET = "whsec_of_the_worker_and_register_0123";
  });
  afterAll(() => {
    if (before === undefined) {
      delete process.env.STRAIT_SIGNING_SECRET;
    } else {
      process.env.STRAIT_SIGNING_SECRET = before;
    }
  });

  test("a loop over them ends with the output, or with the error of the run", async () => {
    let go = Promise.withResolvers<void>();
    const job = defineJob(
      {
        slug: "live-messages",
        input: Schema.Struct({ fails: Schema.Boolean }),
        output: Schema.Struct({ total: Schema.Number }),
        retry: { maxAttempts: 1 },
      },
      async ({ fails }) => {
        // Not before the stream is open: it replays nothing.
        await go.promise;
        if (fails) {
          throw new Error("no stock");
        }
        return { total: 42 };
      }
    );
    await register(client, defineApp({ jobs: [job] }), { worker: true });
    const worker = createWorker({
      address: ADDRESS,
      apiKey: API_KEY,
      apiUrl: API_URL,
      jobs: [job],
    });
    /** What a loop over the messages of a new run gives, until it ends by itself. */
    const follow = async (fails: boolean) => {
      go = Promise.withResolvers<void>();
      const run = await client.trigger(job, { fails });
      const seen: RunMessage<{ readonly total: number }>[] = [];
      setTimeout(() => go.resolve(), 1500);
      for await (const message of run.messages()) {
        seen.push(message);
      }
      return seen;
    };
    try {
      await worker.start();
      const done = await follow(false);
      expect(done.at(-1)).toMatchObject({
        status: "completed",
        output: { total: 42 },
      });
      const failed = await follow(true);
      expect(failed.at(-1)?.status).not.toBe("completed");
      expect(failed.at(-1)?.error).toContain("no stock");
    } finally {
      go.resolve();
      await worker.drain();
      await worker.closed;
    }
  }, 40_000);

  test("a retry on a worker gets the checkpoint and the error of the attempt before", async () => {
    const job = defineJob(
      {
        slug: "live-checkpoint",
        input: Schema.Struct({}),
        output: Schema.Struct({
          attempt: Schema.Number,
          checkpoint: Schema.Json,
          error: Schema.String,
          hasTime: Schema.Boolean,
        }),
        retry: { maxAttempts: 2, initialDelay: "1s" },
      },
      async (_input, ctx) => {
        if (ctx.attempt === 1) {
          await ctx.checkpoint({ page: 7 });
          throw new Error("no stock");
        }
        return {
          attempt: ctx.attempt,
          checkpoint: { ...(ctx.lastCheckpoint as { page: number }) },
          error: ctx.previousError ?? "none",
          hasTime: !Number.isNaN(Date.parse(ctx.lastCheckpointAt ?? "none")),
        };
      }
    );
    await register(client, defineApp({ jobs: [job] }), { worker: true });
    const worker = createWorker({
      address: ADDRESS,
      apiKey: API_KEY,
      apiUrl: API_URL,
      jobs: [job],
    });
    try {
      await worker.start();
      const run = await client.trigger(job, {});
      expect(await run.output({ timeout: "30s" })).toEqual({
        attempt: 2,
        checkpoint: { page: 7 },
        error: expect.stringContaining("no stock"),
        hasTime: true,
      });
    } finally {
      await worker.drain();
      await worker.closed;
    }
  }, 40_000);
});
