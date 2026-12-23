import type { RegisterWorkflowsOptions } from "strait-ts-0.7.2";
import { createClient, register } from "strait-ts-0.7.2";
import { chargeCard, importOrders, sendReceipt, thankCustomer } from "./jobs";
import { checkout } from "./workflows";

/** In 0.7 the settings of a workflow were given to `register`. */
export const checkoutSettings: RegisterWorkflowsOptions["workflows"][number] = {
  slug: "checkout",
  input: checkout.input,
  runTimeoutMs: 604_800_000,
  budgetMs: 10_000,
  retry: { maxAttempts: 4, initialDelaySecs: 5 },
};

export const registerShop = async (url: string): Promise<string> => {
  const client = createClient({
    baseUrl: process.env.STRAIT_API_URL ?? "https://api.strait.dev",
    apiKey: process.env.STRAIT_API_KEY ?? "",
    timeoutMs: 10_000,
    retry: { attempts: 5, maxDelayMs: 60_000 },
  });
  const result = await register(client, {
    url,
    jobs: [sendReceipt, chargeCard, importOrders, thankCustomer],
    workflows: [checkoutSettings],
  });
  return result.jobs.map((job) => `${job.slug}: ${job.status}`).join("\n");
};
