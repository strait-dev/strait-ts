/**
 * `testWorker` and `testTool`: jobs and tools on the real core of the worker, against a gateway in memory.
 */
import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { defineJob } from "../../src/job/define";
import { testJob, testTool, testWorker } from "../../src/testing/index";
import { defineTool } from "../../src/tools/define";
import { defineError } from "../../src/workflow/index";
import { rejection } from "../client/flavors";

const Declined = defineError("declined", {
  data: z.object({ last4: z.string() }),
  retry: false,
});

const WAITED = /after \d+ ms/u;
/** A result without the milliseconds its text counts: the worker counts from when the call was sent. */
const steady = (value: object): unknown =>
  JSON.parse(JSON.stringify(value).replace(WAITED, "after some ms"));

/** A promise and the function that resolves it. */
const gate = () => Promise.withResolvers<void>();

const child = defineJob(
  { slug: "child", input: z.object({ n: z.number() }) },
  async () => null
);

const echo = defineJob(
  { slug: "echo", input: z.object({ n: z.number() }) },
  async ({ n }, ctx) => {
    ctx.log.info("echo", { n });
    await ctx.chunk("a");
    await ctx.chunk("b");
    await ctx.data.set("seen", n);
    await ctx.memory.set("last", n);
    await ctx.spawn(child, { n });
    return { n, attempt: ctx.attempt, key: ctx.idempotencyKey };
  }
);

const ending = defineJob(
  {
    slug: "ending",
    input: z.object({ how: z.string() }),
    errors: [Declined],
  },
  async ({ how }, ctx): Promise<unknown> => {
    switch (how) {
      case "throw":
        throw new Error("it broke");
      case "decline":
        throw new Declined({ last4: "4242" });
      case "not-json":
        return { n: 1n };
      case "hang":
        await new Promise((resolve) =>
          ctx.signal.addEventListener("abort", resolve)
        );
        return null;
      default:
        return how;
    }
  }
);

const add = defineTool(
  {
    name: "add",
    input: z.object({ a: z.number(), b: z.number().default(1) }),
    output: z.object({ sum: z.number() }),
  },
  ({ a, b }) => ({ sum: a + b })
);

describe("testWorker", () => {
  test("a run gives its output and what it asked of Strait", async () => {
    const worker = await testWorker({ jobs: [echo] });
    const result = await worker.run(
      echo,
      { n: 1 },
      { attempt: 2, idempotencyKey: "ik_1", memory: { kept: true } }
    );
    expect(result).toMatchObject({
      status: "completed",
      output: { n: 1, attempt: 2, key: "ik_1" },
      logs: [{ level: "info", message: "echo", data: { n: 1 } }],
      streamed: "ab",
      data: { seen: 1 },
      memory: { kept: true, last: 1 },
      spawned: [{ slug: "child", input: { n: 1 } }],
    });
    await worker.stop();
  });

  test.each(["fine", "throw", "decline", "not-json", "hang"])(
    "a run ends on a worker as testJob says: %s",
    async (how) => {
      const options = how === "hang" ? { timeout: 30 } : {};
      const worker = await testWorker({ jobs: [ending] });
      const onWorker = await worker.run(ending, { how }, options);
      expect(steady(onWorker)).toEqual(
        steady(await testJob(ending, { how }, options))
      );
      await worker.stop();
    }
  );

  test("a value over the inline limit goes both ways", async () => {
    const same = defineJob(
      { slug: "same", input: z.object({ text: z.string() }) },
      async (input) => input
    );
    const worker = await testWorker({ jobs: [same] });
    const text = "x".repeat(1_100_000);
    const result = await worker.run(same, { text });
    expect(result.status === "completed" && result.output.text.length).toBe(
      text.length
    );
    await worker.stop();
  });

  test("a call waits for a slot", async () => {
    const free = gate();
    const started: number[] = [];
    const slow = defineJob(
      { slug: "slow", input: z.object({ n: z.number() }) },
      async ({ n }) => {
        started.push(n);
        await free.promise;
        return n;
      }
    );
    const worker = await testWorker({ jobs: [slow], slots: 1 });
    const both = Promise.all([
      worker.run(slow, { n: 1 }),
      worker.run(slow, { n: 2 }),
    ]);
    await sleep(20);
    expect(started).toEqual([1]);
    free.resolve();
    expect(await both).toMatchObject([{ output: 1 }, { output: 2 }]);
    await worker.stop();
  });

  test("a drain lets the run in flight end, and then no call is taken", async () => {
    const free = gate();
    const slow = defineJob({ slug: "slow", input: z.null() }, async () => {
      await free.promise;
      return "done";
    });
    const worker = await testWorker({ jobs: [slow] });
    const run = worker.run(slow, null);
    const drained = worker.drain();
    await sleep(30);
    free.resolve();
    await drained;
    expect(await run).toMatchObject({ status: "completed", output: "done" });
    expect(await rejection(worker.run(slow, null))).toMatchObject({
      code: "strait.test_worker_stopped",
    });
    expect(await rejection(worker.dropConnection())).toMatchObject({
      code: "strait.test_worker_stopped",
    });
  });

  test("a drain that takes too long aborts the run, whose call then rejects", async () => {
    let aborted = false;
    const stuck = defineJob({ slug: "stuck", input: z.null() }, (_, ctx) => {
      ctx.signal.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise<null>(() => undefined);
    });
    const worker = await testWorker({ jobs: [stuck], drainTimeout: 50 });
    const run = rejection(worker.run(stuck, null));
    await worker.drain();
    expect(await run).toMatchObject({ code: "strait.test_worker_stopped" });
    expect(aborted).toBe(true);
  });

  test("a run goes on over a lost connection, and its result arrives after it", async () => {
    const free = gate();
    let runs = 0;
    const slow = defineJob({ slug: "slow", input: z.null() }, async () => {
      runs += 1;
      await free.promise;
      return "done";
    });
    const worker = await testWorker({
      jobs: [slow],
      reconnect: { initialDelay: 30, jitter: 0 },
    });
    const ended = worker.run(slow, null);
    await sleep(5);
    const again = worker.dropConnection();
    // The run ends while there is no connection.
    free.resolve();
    await again;
    expect(await ended).toMatchObject({ status: "completed", output: "done" });
    expect(runs).toBe(1);
    // A call made while the connection is down goes with the next one.
    const next = worker.dropConnection();
    const late = worker.run(slow, null);
    await next;
    expect(await late).toMatchObject({ status: "completed" });
    expect(runs).toBe(2);
    await worker.stop();
  });

  test("a signal cancels the run on the worker and frees its slot", async () => {
    const worker = await testWorker({ jobs: [ending], slots: 1 });
    const cancel = new AbortController();
    const run = worker.run(ending, { how: "hang" }, { signal: cancel.signal });
    await sleep(5);
    cancel.abort();
    expect(await run).toMatchObject({ status: "canceled" });
    expect(await worker.run(ending, { how: "next" })).toMatchObject({
      output: "next",
    });
    // One that is canceled before it starts never runs.
    expect(
      await worker.run(
        ending,
        { how: "a" },
        {
          signal: AbortSignal.abort(),
        }
      )
    ).toMatchObject({ status: "canceled", calls: [] });
    await worker.stop();
  });

  test("a tool runs next to the jobs", async () => {
    const worker = await testWorker({ jobs: [echo], tools: [add] });
    expect(await worker.call(add, { a: 1 })).toEqual({
      status: "completed",
      output: { sum: 2 },
    });
    await worker.stop();
  });

  test("a definition the worker was not given, an input that is no JSON and a bad worker reject", async () => {
    const worker = await testWorker({ jobs: [echo] });
    expect(await rejection(worker.run(ending, { how: "a" }))).toMatchObject({
      code: "strait.test_not_on_worker",
      message: expect.stringContaining('"ending"'),
    });
    expect(await rejection(worker.call(add, { a: 1 }))).toMatchObject({
      code: "strait.test_not_on_worker",
    });
    expect(await rejection(worker.run(echo, { n: Number.NaN }))).toMatchObject({
      code: "strait.test_not_json",
    });
    await worker.stop();
    expect(await rejection(testWorker({ jobs: [echo, echo] }))).toMatchObject({
      code: "worker_config_invalid",
    });
  });
});

describe("testTool", () => {
  test("the schemas of the tool check its input and its output", async () => {
    expect(await testTool(add, { a: 2, b: 3 })).toEqual({
      status: "completed",
      output: { sum: 5 },
    });
    expect(await testTool(add, { a: "2" as never })).toMatchObject({
      status: "failed",
      error: {
        message: expect.stringContaining('the schema of the tool "add"'),
        retryable: false,
      },
    });
    const wrong = defineTool(
      { ...add, name: "wrong" },
      () => ({ sum: "3" }) as never
    );
    expect(await testTool(wrong, { a: 1 })).toMatchObject({
      status: "failed",
      error: { type: "strait.tool_output_invalid", retryable: false },
    });
  });

  test("an error, the timeout of the tool, the timeout of the call and a cancel", async () => {
    const tool = (timeout: number | undefined, run: () => Promise<null>) =>
      defineTool(
        { name: "tool", input: z.object({}), output: z.null(), timeout },
        run
      );
    const never = () => new Promise<null>(() => undefined);
    expect(
      await testTool(
        tool(undefined, () => Promise.reject(new Declined({ last4: "1" }))),
        {}
      )
    ).toMatchObject({
      status: "failed",
      error: {
        type: "declined",
        undeclaredData: { last4: "1" },
        retryable: false,
      },
    });
    expect(await testTool(tool(20, never), {})).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("20 ms"), retryable: true },
    });
    expect(
      await testTool(tool(undefined, never), {}, { timeout: 25 })
    ).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("raise its timeout") },
    });
    expect(
      await testTool(
        tool(undefined, never),
        {},
        { signal: AbortSignal.timeout(10) }
      )
    ).toEqual({
      status: "canceled",
      error: { message: "The run was canceled", retryable: false },
    });
  });

  test("a tool that no worker takes rejects with the reason", async () => {
    const bad = defineTool({ ...add, name: "a b" }, () => ({ sum: 1 }));
    expect(await rejection(testTool(bad, { a: 1 }))).toMatchObject({
      code: "strait.test_invalid_tool",
    });
  });
});
