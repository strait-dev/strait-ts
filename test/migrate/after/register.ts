import { createClient, register } from "@strait/ts";
import { app } from "./app";

export const registerShop = async (url: string): Promise<string> => {
  const client = createClient({
    timeout: "10s",
    retry: { maxRetries: 5, maxDelay: "1m" },
  });
  const result = await register(client, app, {
    url,
    signingSecret: process.env.STRAIT_SIGNING_SECRET,
  });
  return result.jobs.map((job) => `${job.slug}: ${job.status}`).join("\n");
};
