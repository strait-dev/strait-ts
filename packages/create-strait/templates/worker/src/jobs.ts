import { defineJob } from "@strait/ts";
import { z } from "zod";

/** Summarizes a text. The worker checks the input before the handler sees it. */
export const summarize = defineJob(
  {
    slug: "summarize",
    input: z.object({ text: z.string() }),
    output: z.object({ summary: z.string() }),
    // The settings of a job are code too: `npm run register` sends them to Strait.
    retry: { maxAttempts: 5, initialDelay: "2s" },
    attemptTimeout: "1m",
  },
  async (input) => ({ summary: input.text.slice(0, 80) })
);
