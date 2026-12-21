import { createWorker } from "@strait/ts/worker";

import { jobs } from "./jobs";

// Reads STRAIT_API_KEY (with the workers:connect scope) and STRAIT_WORKER_ADDR, the worker gateway.
// Set STRAIT_CODE_VERSION to the build you deploy, such as the git commit, unless your host gives one
// (GITHUB_SHA, RENDER_GIT_COMMIT, RAILWAY_GIT_COMMIT_SHA, ...). Without either, the version is a hash of the job
// definitions (slugs and schemas), which does not change when only the code inside a job does.
const worker = createWorker({ jobs, queues: ["default"], slots: 4 });

await worker.start();
console.log("worker connected");

// Finish the runs in flight, then stop.
const drain = (): void => {
  console.log("draining...");
  void worker.drain();
};
process.on("SIGTERM", drain);
process.on("SIGINT", drain);

await worker.closed;
