// Tells Strait which jobs this worker runs, and their settings. Run it after each deploy: `npm run register`.
// Reads STRAIT_API_KEY, and STRAIT_API_URL when Strait is not at https://api.strait.dev.
import { createClient, register } from "@strait/ts";

import { app } from "../src/app.ts";

const result = await register(createClient(), app, { worker: true });
for (const job of result.jobs) {
  console.log(`${job.slug}: ${job.status}`);
}
