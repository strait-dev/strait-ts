import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { serve } from "@strait/ts";
import { jobCall } from "./shared/call";

const root = join(import.meta.dir, "..");

test("importing src/main.ts builds nothing and starts nothing; makeWorker() gives a worker to start and drain", async () => {
  process.env.STRAIT_API_KEY = "strait_sk_eval_not_a_real_key";
  process.env.STRAIT_WORKER_ADDR = "https://127.0.0.1:1";
  const main = await import("../src/main");
  const worker = (main.makeWorker as () => { start: unknown; drain: unknown })();
  expect(typeof worker.start).toBe("function");
  expect(typeof worker.drain).toBe("function");
});

test("main.ts drains on SIGTERM and runs on the queue media with 4 slots", async () => {
  const source = await readFile(join(root, "src/main.ts"), "utf8");
  expect(source).toContain("SIGTERM");
  expect(source).toMatch(/drain\s*\(/);
  expect(source).toMatch(/["']media["']/);
  expect(source).toMatch(/slots\s*:\s*4/);
});

test("the job runs with its slug, input and output", async () => {
  const { transcodeVideo } = await import("../src/jobs");
  expect((transcodeVideo as { slug: string }).slug).toBe("transcode-video");
  process.env.NODE_ENV = "development";
  const handler = serve({ jobs: [transcodeVideo as never] });
  const response = await handler(await jobCall("transcode-video", { videoId: "v_1" }, { secret: null }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ videoId: "v_1", done: true });
});
