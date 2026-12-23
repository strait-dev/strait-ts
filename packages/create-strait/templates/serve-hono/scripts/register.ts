// Tells Strait which jobs this handler runs, their settings and its URL. Run it after each deploy: `npm run register`.
// Reads STRAIT_API_KEY, STRAIT_HANDLER_URL and STRAIT_SIGNING_SECRET, and STRAIT_API_URL when Strait is not at
// https://api.strait.dev.
import { createClient, register } from "@strait/ts";

import { app } from "../src/app.ts";

const url = process.env.STRAIT_HANDLER_URL;
if (url === undefined || url === "") {
  throw new Error(
    "Set STRAIT_HANDLER_URL to the public URL of the handler, such as https://my-app.example.com/api/strait"
  );
}

const result = await register(createClient(), app, {
  url,
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
});
for (const job of result.jobs) {
  console.log(`${job.slug}: ${job.status}`);
}
