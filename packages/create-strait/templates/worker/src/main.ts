import { createWorker } from "@strait/ts/worker";

import { app } from "./app.ts";

// Reads STRAIT_API_KEY, a key with the workers:connect scope, STRAIT_API_URL, the URL of the Strait server, and
// STRAIT_WORKER_ADDR, its worker gateway.
const worker = createWorker({
  jobs: app.jobs,
  workflows: app.workflows,
  queues: ["default"],
  slots: 4,
});

// Runs until SIGTERM or Ctrl-C, lets the runs in flight end, and sets the exit code.
await worker.run();
