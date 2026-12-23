import { createWorker, defineTool } from "strait-ts-0.7.2/worker";
import { z } from "zod";
import { chargeCard, sendReceipt } from "./jobs";
import { checkout } from "./workflows";

export const findOrder = defineTool(
  {
    name: "find_order",
    describe: "Finds an order by its id.",
    input: z.object({ orderId: z.string() }),
    output: z.object({ status: z.string() }),
    timeoutMs: 5000,
  },
  async ({ orderId }) => ({ status: orderId === "o_1" ? "paid" : "unknown" })
);

export const makeWorker = () =>
  createWorker({
    jobs: [sendReceipt, chargeCard],
    workflows: [checkout],
    tools: [findOrder],
    slots: 4,
    heartbeatIntervalMs: 5000,
    drainTimeoutMs: 20_000,
    reconnect: { initialDelayMs: 500, maxDelayMs: 10_000 },
  });

if (import.meta.main) {
  const worker = makeWorker();
  process.on("SIGTERM", () => void worker.drain().then(() => process.exit(0)));
  await worker.start();
}
