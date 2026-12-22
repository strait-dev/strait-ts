/**
 * T4 of the 0.8.0 plan at run time: with each schema library, the caller sends the encoded value, the code gets the
 * decoded one, and the reader gets what the code gave. `type-tests/schemas/sides.ts` checks the types of the same
 * definitions. A `test.failing` is a known failure: it must be made a plain test once it passes.
 */
import { describe, expect, test } from "bun:test";
import { type } from "arktype";
import { Schema } from "effect";
import { object, pipe, string, transform } from "valibot";
import { z } from "zod";

import type { AnyJob, AnyWorkflow } from "../src/index";
import { defineJob, defineWorkflow } from "../src/index";
import { testJob, testWorkflow } from "../src/testing/index";

/** What a caller sends. The types of `testJob` ask for the decoded value today: `promise.test-job.decoded-input`. */
const send = (job: AnyJob, input: unknown) => testJob(job, input);

const start = (workflow: AnyWorkflow, input: unknown) =>
  testWorkflow(workflow, { input: input as never }).drive();

const AT = "2026-01-02T00:00:00.000Z";
const toDate = (text: string) => new Date(text);

const zodInput = z.object({ at: z.string().transform(toDate) });
const valibotInput = object({ at: pipe(string(), transform(toDate)) });
const arktypeInput = type({ size: "string.integer.parse" });
const effectInput = Schema.Struct({ size: Schema.NumberFromString });

describe("the caller sends the encoded input and the code gets the decoded one", () => {
  test("Zod", async () => {
    const job = defineJob({ slug: "zod", input: zodInput }, (input) => ({
      year: input.at.getUTCFullYear(),
    }));
    const workflow = defineWorkflow(
      { name: "zod", input: zodInput },
      async (input) => ({ year: input.at.getUTCFullYear() })
    );
    const expected = { status: "completed", output: { year: 2026 } };
    expect(await send(job, { at: AT })).toMatchObject(expected);
    expect(await start(workflow, { at: AT })).toMatchObject(expected);
  });

  test("Valibot", async () => {
    const job = defineJob(
      { slug: "valibot", input: valibotInput },
      (input) => ({ year: input.at.getUTCFullYear() })
    );
    const workflow = defineWorkflow(
      { name: "valibot", input: valibotInput },
      async (input) => ({ year: input.at.getUTCFullYear() })
    );
    const expected = { status: "completed", output: { year: 2026 } };
    expect(await send(job, { at: AT })).toMatchObject(expected);
    expect(await start(workflow, { at: AT })).toMatchObject(expected);
  });

  test("ArkType", async () => {
    const job = defineJob(
      { slug: "arktype", input: arktypeInput },
      (input) => ({
        next: input.size + 1,
      })
    );
    const workflow = defineWorkflow(
      { name: "arktype", input: arktypeInput },
      async (input) => ({ next: input.size + 1 })
    );
    const expected = { status: "completed", output: { next: 4 } };
    expect(await send(job, { size: "3" })).toMatchObject(expected);
    expect(await start(workflow, { size: "3" })).toMatchObject(expected);
  });

  test("Effect Schema", async () => {
    const job = defineJob({ slug: "effect", input: effectInput }, (input) => ({
      next: input.size + 1,
    }));
    const workflow = defineWorkflow(
      { name: "effect", input: effectInput },
      async (input) => ({ next: input.size + 1 })
    );
    const expected = { status: "completed", output: { next: 4 } };
    expect(await send(job, { size: "3" })).toMatchObject(expected);
    expect(await start(workflow, { size: "3" })).toMatchObject(expected);
  });

  test("a decoded input is refused, with the field", async () => {
    const job = defineJob({ slug: "effect", input: effectInput }, () => null);
    const result = await send(job, { size: 3 });
    expect(result).toMatchObject({ status: "failed" });
    expect(JSON.stringify(result)).toContain("size");
  });
});

describe("the code gives the decoded output and the wire has the encoded one", () => {
  const day = z.codec(z.string(), z.date(), {
    decode: toDate,
    encode: (date) => date.toISOString(),
  });

  test("Effect Schema, in a job and in a workflow", async () => {
    const job = defineJob(
      { slug: "effect", input: Schema.Struct({}), output: effectInput },
      () => ({ size: 3 })
    );
    const workflow = defineWorkflow(
      { name: "effect", output: effectInput },
      async () => ({ size: 3 })
    );
    expect((await send(job, {})) as unknown).toMatchObject({
      status: "completed",
      output: { size: "3" },
    });
    expect((await start(workflow, undefined)) as unknown).toMatchObject({
      status: "completed",
      output: { size: "3" },
    });
  });

  // Phase 2: a job takes the Date for the wire value and refuses its own output.
  test.failing("a Zod codec, in a job", async () => {
    const job = defineJob(
      { slug: "zod", input: z.object({}), output: z.object({ day }) },
      () => ({ day: new Date(AT) })
    );
    expect((await send(job, {})) as unknown).toMatchObject({
      status: "completed",
      output: { day: AT },
    });
  });

  // Phase 2: the same in a workflow.
  test.failing("a Zod codec, in a workflow", async () => {
    const workflow = defineWorkflow(
      { name: "zod", output: z.object({ day }) },
      async () => ({ day: new Date(AT) })
    );
    expect((await start(workflow, undefined)) as unknown).toMatchObject({
      status: "completed",
      output: { day: AT },
    });
  });
});

describe("the reader gets the decoded output", () => {
  const child = defineJob(
    { slug: "child", input: Schema.Struct({}), output: effectInput },
    () => ({ size: 3 })
  );

  const readInParent = async () => {
    const parent = defineWorkflow({ name: "parent" }, async (_input, step) => {
      const read = await step.invoke("child", child, {});
      return { type: typeof read.size };
    });
    const run = testWorkflow(parent, { input: undefined });
    await run.drive();
    return run.resolveInvoke("child", { output: { size: "3" } });
  };

  // Phase 2: `step.invoke` says `size` is a number, and gives the string of the wire.
  test.failing("Effect Schema, in a parent workflow", async () => {
    expect(await readInParent()).toMatchObject({
      status: "completed",
      output: { type: "number" },
    });
  });
});
