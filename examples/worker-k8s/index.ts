import { createClient } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import type { WorkerTransport } from "@strait/ts/worker";

import { syncInventory } from "../_shared/sync-inventory";

// Replace with your real gRPC transport (e.g. via @connectrpc/connect-node).
declare function openWorkerStream(opts: {
  baseUrl: string;
  apiKey: string;
}): Promise<WorkerTransport>;

const worker = createWorker({
  workerId: process.env.HOSTNAME ?? "wkr-local",
  name: "billing-worker",
  queues: ["default"],
  slotsTotal: 8,
  jobs: [syncInventory],
  transportFactory: () =>
    openWorkerStream({
      baseUrl: "https://api.strait.dev",
      apiKey: process.env.STRAIT_API_KEY ?? "",
    }),
  clientFactory: (jwt) =>
    createClient({
      baseUrl: "https://api.strait.dev",
      auth: { type: "runToken", token: jwt },
    }),
});

await worker.start();

const shutdown = async (): Promise<void> => {
  console.log("draining…");
  await worker.drain();
  await worker.stop();
  process.exit(0);
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
