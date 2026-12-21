// Registers the jobs of this handler with Strait. Run it after each deploy: `bun run register`.
// Reads STRAIT_API_URL, STRAIT_API_KEY and STRAIT_SIGNING_SECRET, and STRAIT_HANDLER_URL, the public URL of the handler.
import { register } from "@strait/ts";
import { createClientFromEnv } from "@strait/ts/node";

import { jobs } from "../src/jobs";

const url = process.env.STRAIT_HANDLER_URL;
if (url === undefined || url === "") {
  throw new Error(
    "Set STRAIT_HANDLER_URL to the public URL of the handler, such as https://my-app.example.com/api/strait"
  );
}

const result = await register(createClientFromEnv(), {
  url,
  jobs,
  // Sent only when a job is created; rotate it later with client.jobs.updateEndpoint.
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
});
for (const job of result.jobs) {
  console.log(`${job.slug}: ${job.status}`);
}
