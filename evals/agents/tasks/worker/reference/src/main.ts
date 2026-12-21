import { createWorker } from "@strait/ts/worker";
import { transcodeVideo } from "./jobs";

export const makeWorker = () => createWorker({ queues: ["media"], slots: 4, jobs: [transcodeVideo] });

if (import.meta.main) {
  const worker = makeWorker();
  process.on("SIGTERM", () => void worker.drain().then(() => process.exit(0)));
  await worker.start();
}
