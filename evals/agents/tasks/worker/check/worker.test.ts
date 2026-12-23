import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { testJob } from "@strait/ts/testing";

const root = join(import.meta.dir, "..");
const main = join(root, "src/main.ts");

test("importing src/main.ts starts nothing; makeWorker() gives a worker to start and drain", async () => {
  process.env.STRAIT_API_KEY = "strait_sk_eval_not_a_real_key";
  process.env.STRAIT_WORKER_ADDR = "https://127.0.0.1:1";
  const { makeWorker } = await import("../src/main");
  const worker = makeWorker();
  expect(typeof worker.start).toBe("function");
  expect(typeof worker.drain).toBe("function");
});

test("src/main.ts connects to the gateway of the environment, and exits with 0 on SIGTERM", async () => {
  const connected = Promise.withResolvers<string>();
  const gateway = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { open: () => connected.resolve("connected"), data: () => undefined },
  });
  const worker = Bun.spawn(["bun", main], {
    cwd: root,
    env: {
      ...process.env,
      STRAIT_API_KEY: "strait_sk_eval_not_a_real_key",
      STRAIT_WORKER_ADDR: `http://127.0.0.1:${gateway.port}`,
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    expect(await Promise.race([connected.promise, worker.exited])).toBe("connected");
    worker.kill("SIGTERM");
    expect(await worker.exited).toBe(0);
    expect(worker.signalCode).toBeNull();
  } finally {
    worker.kill("SIGKILL");
    gateway.stop(true);
  }
}, 60_000);

test("the worker takes the queue media with 4 slots", async () => {
  const source = await readFile(main, "utf8");
  expect(source).toMatch(/["']media["']/);
  expect(source).toMatch(/slots\s*:\s*4/);
});

test("the job runs with its slug, input and output", async () => {
  const { transcodeVideo } = await import("../src/jobs");
  expect(transcodeVideo.slug).toBe("transcode-video");
  expect(await testJob(transcodeVideo, { videoId: "v_1" })).toMatchObject({
    status: "completed",
    output: { videoId: "v_1", done: true },
  });
});
