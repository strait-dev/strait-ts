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

// Drains on SIGTERM and SIGINT; the exit code is 0 after a drain and 1 after an error.
await worker.run();
