// src/worker.ts
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

import { syncInventory } from "../_shared/sync-inventory";

type Env = {
  readonly STRAIT_SIGNING_SECRET: string;
};

// Workers get their secrets as bindings, not process.env, so pass the secret in.
export default toCloudflareHandler((env: Env) => ({
  jobs: [syncInventory],
  signingSecret: env.STRAIT_SIGNING_SECRET,
}));
