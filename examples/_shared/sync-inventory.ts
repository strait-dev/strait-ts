import { defineJob } from "@strait/ts";
import { z } from "zod";

export const syncInventory = defineJob({
  name: "Sync Inventory",
  slug: "sync-inventory",
  schema: z.object({ sku: z.string() }),
  maxAttempts: 3,
  retryStrategy: "exponential",
  timeoutSecs: 60,
  run: async (payload, ctx) => {
    ctx.logger.info("Syncing", { sku: payload.sku, attempt: ctx.attempt });

    // On a retry, resume from the last checkpoint instead of restarting,
    // and log why the previous attempt failed.
    if (ctx.previousError) {
      ctx.logger.warn("Retrying after failure", {
        previousError: ctx.previousError,
        resumeFrom: ctx.lastCheckpoint,
      });
    }

    // Server-injected secrets are available on ctx.secrets (from X-Secret-*).
    const apiKey = ctx.secrets?.inventory_api_key;

    await ctx.heartbeat();
    await ctx.checkpoint({ stage: "synced", sku: payload.sku });
    return {
      sku: payload.sku,
      syncedAt: new Date().toISOString(),
      authenticated: Boolean(apiKey),
    };
  },
});
