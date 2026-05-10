import { defineJob, zodSchema } from "@strait/ts";
import { createConnectWorkerTransport } from "@strait/ts/worker/transport";
import { createWorker } from "@strait/ts/worker";
import { createClient } from "@strait/ts";

const apiKey = process.env.STRAIT_API_KEY;
if (!apiKey) {
  throw new Error("STRAIT_API_KEY is required");
}

const sendEmailJob = defineJob({
  name: "Send Email",
  slug: "send-email",
  projectId: process.env.STRAIT_PROJECT_ID ?? "proj_default",
  executionMode: "worker",
  schema: zodSchema({
    parse: (input: unknown) => input as { to: string; subject: string },
    toJSON: () => ({ type: "object" }),
  }),
  run: async (payload) => {
    console.log(`sending email to ${payload.to}: ${payload.subject}`);
    return { delivered: true };
  },
});

const worker = createWorker({
  workerId: `wkr_${process.pid}`,
  name: "starter-worker",
  queues: ["default"],
  slotsTotal: 4,
  jobs: [sendEmailJob],
  transportFactory: () =>
    createConnectWorkerTransport({
      baseUrl: "https://api.strait.dev",
      apiKey,
    }),
  clientFactory: (jwt) => createClient({ apiKey: jwt }),
});

await worker.start();
console.log("worker started");

const shutdown = async (): Promise<void> => {
  console.log("draining...");
  await worker.drain();
  await worker.stop();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
