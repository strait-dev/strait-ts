import { defineApp } from "@strait/ts";
import { orderApproved, orderSigned } from "./events.js";
import { chargeCard, countStock, sendDay, sendReceipt } from "./jobs.js";
import { checkout, reserveStock } from "./workflows.js";

/** Everything of the shop in one value: the server runs it, and other packages use its type. */
export const app = defineApp({
  jobs: [sendReceipt, chargeCard, sendDay, countStock],
  workflows: [reserveStock, checkout],
  events: [orderApproved, orderSigned],
});

export type App = typeof app;
