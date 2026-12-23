/** The jobs and the workflow every serve host of the runtime matrix serves. */
import { defineJob, defineWorkflow } from "@strait/ts";
import { Schema } from "effect";

export const jobs = [
  defineJob(
    { slug: "echo", input: Schema.Struct({ text: Schema.String }) },
    async (input) => ({ echoed: input.text })
  ),
  defineJob(
    { slug: "size", input: Schema.Struct({ text: Schema.String }) },
    async (input) => ({ size: input.text.length })
  ),
];

export const workflows = [
  defineWorkflow(
    { slug: "double", input: Schema.Struct({ n: Schema.Number }) },
    async (input, step) => {
      const doubled = await step.run("double", () => input.n * 2);
      return { doubled };
    }
  ),
];

/** The options of `serve()`, from the variables of the host: `process.env`, `Deno.env` or the bindings of a Worker. */
export const optionsFrom = (env) => ({
  jobs,
  workflows,
  signingSecret: env.STRAIT_SIGNING_SECRET,
  apiUrl: env.STRAIT_API_URL,
  codeVersion: env.STRAIT_CODE_VERSION,
});
