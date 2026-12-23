/**
 * A worker that is a process of its own by `worker.run()`, for `run.test.ts`, which bundles this file and runs it on
 * Node and on Bun. `RUN_MODE=stops-itself` lets the code stop the worker, and `RUN_MODE=busy` keeps the process busy for
 * longer than two signals count as one, right after the first signal. It prints one `APP <word>` line per event.
 */
import { createWorker } from "../../src/worker";

const log = (...words: readonly unknown[]) => console.log("APP", ...words);
const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const worker = createWorker({
  drainTimeout: Number(process.env.RUN_DRAIN_MS ?? "10000"),
  reconnect: { initialDelay: 50, maxDelay: 50, jitter: 0 },
  jobs: [
    {
      slug: "slow",
      run: async () => {
        log("started");
        await pause(800);
        return "slow done";
      },
    },
    {
      slug: "deaf",
      run: async () => {
        log("started");
        await pause(120_000);
        return null;
      },
    },
  ],
});

const running = worker.run();
if (running !== worker.run()) {
  log("ran twice");
}
if (process.env.RUN_MODE === "busy") {
  process.once("SIGTERM", () => {
    const until = performance.now() + 900;
    while (performance.now() < until) {
      // Busy: nothing else runs.
    }
  });
}
if (process.env.RUN_MODE === "stops-itself") {
  await worker.start();
  await worker.stop();
}
await running;
log("after", process.listenerCount("SIGTERM"), process.exitCode ?? 0);
if (process.env.RUN_MODE === "stops-itself") {
  await pause(300);
  log("goes on");
}
