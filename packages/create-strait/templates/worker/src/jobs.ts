import { defineJob } from "@strait/ts";
import { z } from "zod";

/**
 * Summarizes a text. Strait sends its runs to this worker over the stream; the worker checks the input before
 * `run` sees it.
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

/** Every job this worker runs: it registers their slugs when it connects. */
export const jobs = [summarize];
