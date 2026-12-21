import { defineJob } from "@strait/ts";
import { z } from "zod";

/**
 * Summarizes a text. Strait calls it at the handler URL with `?strait_job=summarize` and a signed body; serve()
 * checks the signature and the input before `run` sees it.
 */
export const summarize = defineJob(
  {
    slug: "summarize",
    name: "Summarize",
    input: z.object({ text: z.string() }),
    output: z.object({ summary: z.string() }),
  },
  async (input) => ({ summary: input.text.slice(0, 80) })
);

/** Every job this handler serves: serve() and the register script read this list. */
export const jobs = [summarize];
