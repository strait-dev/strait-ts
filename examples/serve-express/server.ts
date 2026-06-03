import express from "express";
import { createClient } from "@strait/ts";
import { verifyNotificationWebhook } from "@strait/ts/node";
import { toExpressHandler } from "@strait/ts/serve/express";

import { syncInventory } from "../_shared/sync-inventory";

const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
if (!STRAIT_SIGNING_SECRET) {
  throw new Error("STRAIT_SIGNING_SECRET env var is required");
}

const app = express();

app.post(
  "/api/strait",
  toExpressHandler({
    signingSecret: STRAIT_SIGNING_SECRET,
    jobs: [syncInventory],
    // For multi-job endpoints, the server routes by X-Job-Slug. Until that
    // ships, pass an explicit server-job-id -> slug map so X-Job-ID can route
    // even when jobs were registered in another process:
    //   jobIds: { job_aaa: "sync-inventory", job_bbb: "other-job" },
    clientFactory: (jwt) =>
      createClient({
        baseUrl: "https://api.strait.dev",
        auth: { type: "runToken", token: jwt },
      }),
  })
);

// Notification webhooks (subscription deliveries) use a distinct 3-part
// signing scheme from the push handler above — verify them explicitly. Mount
// with a raw-body parser so the bytes match what was signed.
app.post(
  "/webhooks/strait",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const ok = verifyNotificationWebhook({
      payload: req.body as Buffer,
      signatureHeader: String(req.headers["x-strait-signature"] ?? ""),
      timestamp: String(req.headers["x-strait-timestamp"] ?? ""),
      deliveryId: String(req.headers["x-strait-delivery-id"] ?? ""),
      secret: STRAIT_SIGNING_SECRET,
    });
    if (!ok) {
      res.status(401).send("invalid signature");
      return;
    }
    // Process the notification event (req.body is the raw JSON payload)...
    res.status(200).send("ok");
  }
);

app.listen(3000, () => {
  console.log("Strait worker listening on :3000");
});
