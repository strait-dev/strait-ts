import { defineJob } from "@strait/ts";
import { z } from "zod";

// Retries, timeouts and queues are set on the job in the dashboard or with the CLI; the code declares the input
// and the handler.
export const syncInventory = defineJob(
  {
    slug: "sync-inventory",
    name: "Sync Inventory",
    input: z.object({ sku: z.string() }),
  },
  async (input, ctx) => {
    ctx.log.info("Syncing", { sku: input.sku, attempt: ctx.attempt });

    // On a retry, resume from the last checkpoint instead of restarting,
    // and log why the previous attempt failed.
    if (ctx.previousError !== undefined) {
      ctx.log.warn("Retrying after failure", {
        previousError: ctx.previousError,
        resumeFrom: ctx.lastCheckpoint,
      });
    }

    // Secrets the server gives the run are on ctx.secrets.
    const apiKey = ctx.secrets["inventory_api_key"];

    await ctx.progress(50, "inventory fetched");
    await ctx.checkpoint({ stage: "synced", sku: input.sku });
    return {
      sku: input.sku,
      syncedAt: new Date().toISOString(),
      authenticated: apiKey !== undefined,
    };
  }
);
