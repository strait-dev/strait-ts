import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

import { app } from "./app.ts";

// A Worker gets its secrets as bindings, and toCloudflareHandler gives them to serve(). In production it needs
// STRAIT_SIGNING_SECRET and answers no call without it. `npm run dev` runs without one.
export default toCloudflareHandler(() => ({
  jobs: app.jobs,
  workflows: app.workflows,
}));
