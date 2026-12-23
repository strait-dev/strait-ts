import { defineTool } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import { z } from "zod";
import { chargeCard, sendReceipt } from "./jobs";
import { checkout } from "./workflows";

export const findOrder = defineTool(
  {
    name: "find_order",
    description: "Finds an order by its id.",
    input: z.object({ orderId: z.string() }),
    output: z.object({ status: z.string() }),
    timeout: "5s",
  },
  async ({ orderId }) => ({ status: orderId === "o_1" ? "paid" : "unknown" })
);

export const makeWorker = () =>
  createWorker({
    jobs: [sendReceipt, chargeCard],
    workflows: [checkout],
    tools: [findOrder],
    slots: 4,
    heartbeatInterval: "5s",
    drainTimeout: "20s",
    reconnect: { initialDelay: "500ms", maxDelay: "10s" },
  });

if (import.meta.main) {
  await makeWorker().run();
}
