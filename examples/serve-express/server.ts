import { SignatureRefusal, verifyRequest } from "@strait/ts/serve";
import { toExpressHandler } from "@strait/ts/serve/express";
import express from "express";

import { syncInventory } from "../_shared/sync-inventory";

const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
if (!STRAIT_SIGNING_SECRET) {
  throw new Error("STRAIT_SIGNING_SECRET env var is required");
}

const app = express();

// Mount the Strait route before express.json(): the signature covers the exact bytes Strait
// sent. With several jobs on one endpoint, add ?strait_job=<slug> to the endpoint URL.
app.post("/api/strait", toExpressHandler({ jobs: [syncInventory] }));

// Notification webhooks are signed like job calls, without a run id. Mount with a raw-body
// parser so the bytes match what was signed.
app.post(
  "/webhooks/strait",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) {
      res.status(415).send("send application/json");
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") {
        headers.set(name, value);
      }
    }
    try {
      await verifyRequest(
        new Request("http://localhost/webhooks/strait", {
          method: "POST",
          headers,
          body: new Uint8Array(body),
        }),
        STRAIT_SIGNING_SECRET
      );
    } catch (error) {
      if (error instanceof SignatureRefusal) {
        res.status(401).send(error.code);
        return;
      }
      throw error;
    }
    // Process the notification event (body is the raw JSON payload)...
    res.status(200).send("ok");
  }
);

app.listen(3000, () => {
  console.log("Strait worker listening on :3000");
});
