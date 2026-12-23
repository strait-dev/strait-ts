/**
 * What `testJob` takes and gives besides the output: earlier data and memory, children, logs, a cancel and a timeout.
 */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { defineJob } from "../../src/job/define";
import { testJob } from "../../src/testing/index";
import { rejection } from "../client/flavors";

const child = defineJob(
  { slug: "child", input: z.object({ n: z.number() }) },
  async () => null
);
const waits = defineJob({ slug: "waits", input: z.null() }, async (_, ctx) => {
  await ctx.data.set("started", true);
  await new Promise<void>((resolve) =>
    ctx.signal.addEventListener("abort", () => resolve())
  );
  return "late";
});

describe("testJob", () => {
  test("a job reads what earlier attempts and runs kept, and the result has what it keeps", async () => {
    const job = defineJob({ slug: "sync", input: z.null() }, async (_, ctx) => {
      const cursor = await ctx.memory.get("cursor", z.string());
      const tries = (await ctx.data.get("tries", z.number())) ?? 0;
      await ctx.data.set("tries", tries + 1);
      await ctx.memory.set("cursor", `${cursor}+`);
      await ctx.memory.set("at", new Date(0));
      await ctx.memory.delete("old");
      return cursor;
    });
    expect(
      await testJob(job, null, {
        data: { tries: 1 },
        memory: { cursor: "page_3", old: 1 },
      })
    ).toMatchObject({
      status: "completed",
      output: "page_3",
      data: { tries: 2 },
      memory: { cursor: "page_3+", at: "1970-01-01T00:00:00.000Z" },
    });
  });

  test("children, streamed text and log lines come in order", async () => {
    const job = defineJob(
      { slug: "parent", input: z.null() },
      async (_, ctx) => {
        const first = await ctx.spawn(child, { n: 1 });
        const second = await ctx.spawn(child, { n: 2 });
        ctx.log.warn("two", { ids: 2 });
        await ctx.chunk("Hel");
        await ctx.chunk("lo", { done: true });
        return first.id === second.id;
      }
    );
    expect(await testJob(job, null)).toMatchObject({
      output: false,
      spawned: [
        { slug: "child", input: { n: 1 } },
        { slug: "child", input: { n: 2 } },
      ],
      logs: [{ level: "warn", message: "two", data: { ids: 2 } }],
      streamed: "Hello",
    });
  });

  test("continueAsNew gives the new run, and this one goes on as on the server", async () => {
    const job = defineJob(
      { slug: "again", input: z.object({ page: z.number() }) },
      async ({ page }, ctx) => {
        const next = await ctx.continueAsNew({ page: page + 1 });
        return { next: next.id, of: next.continuation_of };
      }
    );
    const result = await testJob(job, { page: 1 });
    expect(result).toMatchObject({
      status: "completed",
      output: { next: "run_continued", of: "run_test" },
      spawned: [],
    });
    expect(result.calls).toContainEqual({
      name: "continue",
      input: { payload: { page: 2 } },
    });
  });

  test("a cancel ends the run at once, with what it did until then", async () => {
    expect(
      await testJob(waits, null, { signal: AbortSignal.timeout(10) })
    ).toMatchObject({ status: "canceled", data: { started: true } });
    expect(
      await testJob(waits, null, { signal: AbortSignal.abort() })
    ).toMatchObject({ status: "canceled" });
  });

  test("a timeout fails the attempt, and Strait would try again", async () => {
    let deadline: Date | undefined;
    const job = defineJob({ slug: "slow", input: z.null() }, (_, ctx) => {
      ({ deadline } = ctx);
      return new Promise<null>(() => undefined);
    });
    expect(await testJob(job, null, { timeout: 20 })).toMatchObject({
      status: "failed",
      error: { message: expect.stringContaining("20 ms"), retryable: true },
    });
    expect(deadline).toBeInstanceOf(Date);
    expect(
      await rejection(testJob(job, null, { timeout: "soon" as never }))
    ).toMatchObject({ code: "strait.test_invalid_option" });
  });

  test("the input and the output go through JSON, as in Strait", async () => {
    const at = defineJob(
      { slug: "at", input: z.object({ at: z.string() }) },
      async (input) => ({ at: new Date(input.at), left: undefined })
    );
    const date = "2026-01-02T03:04:05.000Z";
    const result = await testJob(at, { at: date });
    expect(result.status === "completed" && result.output).toStrictEqual({
      at: date,
    } as never);
    const big = defineJob({ slug: "big", input: z.null() }, async () => 1n);
    expect(await testJob(big, null)).toMatchObject({
      status: "failed",
      error: { type: "strait.not_json", retryable: false },
    });
    expect(await rejection(testJob(child, { n: Number.NaN }))).toMatchObject({
      code: "strait.test_not_json",
    });
  });
});
