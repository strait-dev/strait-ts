/**
 * The definitions of the golden values after their owner upgraded: the code of `definitions-0.7.2.ts` on the API of
 * this repo. Rename here what 0.8.0 renames, and change nothing else.
 */
import { type } from "arktype";
import { Schema } from "effect";
import * as v from "valibot";
import { z } from "zod";
import { customSchema, defineJob, defineWorkflow } from "../../src/index";

/** A job whose schema has no JSON Schema form, so its definition says `null`. */
const plainJob = defineJob(
  { slug: "plain", input: customSchema((value) => value) },
  async () => null
);
const effectJob = defineJob(
  {
    slug: "effect",
    input: Schema.Struct({
      to: Schema.String,
      cents: Schema.NumberFromString,
      note: Schema.optionalKey(Schema.String),
    }),
    output: Schema.Struct({ at: Schema.DateFromString }),
  },
  async () => ({ at: new Date(0) })
);
const zodJob = defineJob(
  {
    slug: "zod",
    input: z.object({ to: z.email(), kind: z.enum(["a", "b"]).default("a") }),
    output: z.array(z.number().int()),
  },
  async () => [1]
);
/**
 * 0.8.0 has no `valibotSchema`. A job whose input was wrapped sent no JSON Schema, and `customSchema` keeps that and the
 * code version. The schema given as it is, which the guides show, sends its JSON Schema: a changed definition, so a
 * new code version when the app sets none (docs/schema-adapters.md).
 */
const valibotJob = defineJob(
  {
    slug: "valibot",
    input: customSchema((value) =>
      v.parse(v.object({ to: v.string() }), value)
    ),
  },
  async () => null
);
const arktypeJob = defineJob(
  { slug: "arktype", input: type({ to: "string", "count?": "number" }) },
  async () => null
);

const plainWorkflow = defineWorkflow({ slug: "plain-flow" }, async () => null);
const schemaWorkflow = defineWorkflow(
  {
    slug: "schema-flow",
    input: Schema.Struct({ cents: Schema.NumberFromString }),
    output: z.object({ ok: z.boolean() }),
  },
  async () => ({ ok: true })
);
/** 0.7.2 took these settings in a plain object of `register`. Since 0.8.0 they are options of `defineWorkflow`. */
const registration = defineWorkflow(
  {
    slug: "registered-flow",
    name: "Registered",
    description: "A workflow with every setting 0.7.2 takes.",
    input: z.object({ cart: z.string() }),
    budget: "10s",
    callTimeout: "1m",
    runTimeout: "1h",
    versionGonePolicy: "hold",
    retry: {
      maxAttempts: 5,
      backoff: "exponential",
      initialDelay: "2s",
      maxDelay: "1m",
      jitterPct: 10,
      giveUpAfter: "10m",
      retryOn: ["crash", "job_error"],
    },
  },
  async () => null
);

/** The sets of definitions whose code version and describe answer are golden, by name. */
export const definitions = {
  nothing: { jobs: [], workflows: [] },
  "a plain job": { jobs: [plainJob], workflows: [] },
  "an Effect Schema": { jobs: [effectJob], workflows: [] },
  zod: { jobs: [zodJob], workflows: [] },
  valibot: { jobs: [valibotJob], workflows: [] },
  arktype: { jobs: [arktypeJob], workflows: [] },
  "a plain workflow": { jobs: [], workflows: [plainWorkflow] },
  "a workflow with schemas": { jobs: [], workflows: [schemaWorkflow] },
  "a registration": { jobs: [], workflows: [registration] },
  "all of them, in another order": {
    jobs: [zodJob, plainJob, effectJob],
    workflows: [schemaWorkflow, registration, plainWorkflow],
  },
};

/** A workflow whose output is the step key of each of its steps, under a text that says where the step is. */
export const stepKeys = defineWorkflow(
  { slug: "keys" },
  async (_input: undefined, step) => {
    const keys: Record<string, string> = {};
    const note = (where: string) => (info: { readonly key: string }) => {
      keys[where] = info.key;
    };
    await step.run("charge", note("charge"));
    await step.run("charge", note("charge, the second of that name"));
    await step.run("Zahlung é 🚀", note("a name that is not ASCII"));
    await step.run("Zahlung e\u0301", note("the same letter, composed"));
    await step.all("pages", [
      (branch) => branch.run("charge", note("pages > 0 > charge")),
      (branch) => branch.run("charge", note("pages > 1 > charge")),
    ]);
    await step.all("pages", [
      (branch) => branch.run("charge", note("second pages > 0 > charge")),
    ]);
    await step.race("a/b:c%", {
      "x/y:z%": (branch) =>
        branch.all("inner", {
          eu: async (leaf) => {
            await leaf.run("charge", note("escaped > inner > eu > charge"));
            await leaf.run("charge", note("escaped > inner > eu > charge 2"));
          },
        }),
    });
    return keys;
  }
);
