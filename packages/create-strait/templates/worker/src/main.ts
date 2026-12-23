import { createWorker } from "@strait/ts/worker";

import { app } from "./app.ts";

// Reads STRAIT_API_KEY, a key with the workers:connect scope, and STRAIT_WORKER_ADDR, the worker gateway.
const worker = createWorker({
  jobs: app.jobs,
  workflows: app.workflows,
  queues: ["default"],
  slots: 4,
});

// Runs until SIGTERM or Ctrl-C, lets the runs in flight end, and sets the exit code.
await worker.run();
