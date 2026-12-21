import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";

import { jobs } from "./jobs";

type Env = {
  readonly STRAIT_SIGNING_SECRET: string;
};

// Workers get their secrets as bindings: toCloudflareHandler builds serve() from env, which is also where it reads
// STRAIT_CODE_VERSION, CF_PAGES_COMMIT_SHA and CF_PAGES_URL. Route POST /api/strait to this Worker.
export default toCloudflareHandler((env: Env) => ({
  jobs,
  secret: env.STRAIT_SIGNING_SECRET,
}));
