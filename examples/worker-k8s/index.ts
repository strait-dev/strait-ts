import { createWorker } from "@strait/ts/worker";

import { syncInventory } from "../_shared/sync-inventory";

// Reads STRAIT_API_KEY and STRAIT_WORKER_ADDR from the environment.
const worker = createWorker({
  workerId: process.env.HOSTNAME,
  name: "billing-worker",
  queues: ["default"],
  slots: 8,
  jobs: [syncInventory],
  onNotice: (notice) => console.warn(notice.message),
});

process.on("SIGTERM", () => void worker.drain());
process.on("SIGINT", () => void worker.drain());

await worker.start();
try {
  await worker.closed;
} catch (error) {
  console.error(error);
  process.exit(1);
}
