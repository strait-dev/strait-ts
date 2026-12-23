import { defineApp } from "@strait/ts";
import { chargeCard, importOrders, sendReceipt } from "./jobs";
import { approved, checkout, thankCustomer } from "./workflows";

export const app = defineApp({
  jobs: [sendReceipt, chargeCard, importOrders],
  workflows: [checkout, thankCustomer],
  events: [approved],
});
export type App = typeof app;
