import { createWorker } from "@strait/ts/worker";
import { transcodeVideo } from "./jobs";

export const makeWorker = () => createWorker({ queues: ["media"], slots: 4, jobs: [transcodeVideo] });

if (import.meta.main) {
  await makeWorker().run();
}
