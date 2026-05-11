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
    ctx.logger.info("Syncing", { sku: payload.sku });
    await ctx.heartbeat();
    return { sku: payload.sku, syncedAt: new Date().toISOString() };
  },
});
