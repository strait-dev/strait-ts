/**
 * T4: the three types of a schema that changes the value, with each library: what the caller sends, what the code
 * gets or gives, and what the reader gets. `test/schema-sides.test.ts` checks the same definitions at run time.
 */
import { defineJob, defineWorkflow, type InputOf, type OutputOf, type Step } from "@strait/ts";
import { defineTool } from "@strait/ts/worker";
import { type } from "arktype";
import { Schema } from "effect";
import { pipe, object, string, transform } from "valibot";
import { z } from "zod";

declare const step: Step;

const zodJob = defineJob(
  { slug: "zod-job", input: z.object({ at: z.string().transform((text) => new Date(text)) }) },
  async (input) => {
    //=> [zod.job.handled] input: { at: Date }
    return input.at.getTime();
  }
);
//=> [zod.job.sent] type InputOf<typeof zodJob> is { at: string }

const valibotJob = defineJob(
  { slug: "valibot-job", input: object({ at: pipe(string(), transform((text) => new Date(text))) }) },
  async (input) => {
    //=> [valibot.job.handled] input: { at: Date }
    return input.at.getTime();
  }
);
//=> [valibot.job.sent] type InputOf<typeof valibotJob> is { at: string }

const arktypeJob = defineJob({ slug: "arktype-job", input: type({ size: "string.integer.parse" }) }, async (input) => {
  //=> [arktype.job.handled] input: { size: number }
  return input.size;
});
//=> [arktype.job.sent] type InputOf<typeof arktypeJob> is { size: string }

const effectJob = defineJob(
  { slug: "effect-job", input: Schema.Struct({ size: Schema.NumberFromString }) },
  async (input) => {
    //=> [effect-schema.job.handled] input: { readonly size: number }
    return input.size;
  }
);
//=> [effect-schema.job.sent] type InputOf<typeof effectJob> is { readonly size: string }

const day = z.codec(z.string(), z.date(), { decode: (text) => new Date(text), encode: (date) => date.toISOString() });
const zodCodecJob = defineJob({ slug: "zod-codec-job", input: z.object({}), output: z.object({ day }) }, async () => ({
  day: new Date(0),
}));
//=> [zod-codec.job.read] type OutputOf<typeof zodCodecJob> is { day: Date }

const effectOutputJob = defineJob(
  { slug: "effect-output-job", input: Schema.Struct({}), output: Schema.Struct({ size: Schema.NumberFromString }) },
  async () => ({ size: 3 })
);
//=> [effect-schema.job.read] type OutputOf<typeof effectOutputJob> is { readonly size: number }

const nullJob = defineJob({ slug: "null-job", input: z.object({}) }, async () => null);
//=> [no-schema.job.null] type OutputOf<typeof nullJob> is null

const stateJob = defineJob({ slug: "state-job", input: z.object({}) }, async () => ({ state: "open" }));
//=> [no-schema.job.literal] type OutputOf<typeof stateJob> is { state: "open" }

const voidJob = defineJob({ slug: "void-job", input: z.object({}) }, async () => {});
//=> [no-schema.job.void] type OutputOf<typeof voidJob> is null

const dateJob = defineJob({ slug: "date-job", input: z.object({}) }, () => ({ at: new Date(0) }));
//=> [no-schema.job.json] type OutputOf<typeof dateJob> is { at: string }

const zodWorkflow = defineWorkflow(
  { slug: "zod-workflow", input: z.object({ at: z.string().transform((text) => new Date(text)) }) },
  async (input) => {
    //=> [zod.workflow.handled] input: { at: Date }
    return input.at.getTime();
  }
);
//=> [zod.workflow.sent] type InputOf<typeof zodWorkflow> is { at: string }

const valibotWorkflow = defineWorkflow(
  { slug: "valibot-workflow", input: object({ at: pipe(string(), transform((text) => new Date(text))) }) },
  async (input) => {
    //=> [valibot.workflow.handled] input: { at: Date }
    return input.at.getTime();
  }
);
//=> [valibot.workflow.sent] type InputOf<typeof valibotWorkflow> is { at: string }

const arktypeWorkflow = defineWorkflow(
  { slug: "arktype-workflow", input: type({ size: "string.integer.parse" }) },
  async (input) => {
    //=> [arktype.workflow.handled] input: { size: number }
    return input.size;
  }
);
//=> [arktype.workflow.sent] type InputOf<typeof arktypeWorkflow> is { size: string }

const effectWorkflow = defineWorkflow(
  {
    slug: "effect-workflow",
    input: Schema.Struct({ size: Schema.NumberFromString }),
    output: Schema.Struct({ size: Schema.NumberFromString }),
  },
  async (input) => {
    //=> [effect-schema.workflow.handled] input: { readonly size: number }
    return { size: input.size };
  }
);
//=> [effect-schema.workflow.sent] type InputOf<typeof effectWorkflow> is { readonly size: string }

export const readInParent = async () => {
  const child = await step.invoke("child", effectWorkflow, { size: "3" });
  //=> [effect-schema.workflow.read] child: { readonly size: number }
  return child;
};

defineTool(
  { name: "zod_tool", input: z.object({ at: z.string().transform((text) => new Date(text)) }), output: z.object({}) },
  (input) => {
    //=> [zod.tool.handled] input: { at: Date }
    return input.at.getTime() > 0 ? {} : {};
  }
);

export const definitions = [zodJob, valibotJob, arktypeJob, effectJob, zodCodecJob, effectOutputJob];
export const workflows = [zodWorkflow, valibotWorkflow, arktypeWorkflow, effectWorkflow];
