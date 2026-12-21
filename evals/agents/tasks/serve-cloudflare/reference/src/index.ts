import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { syncContact } from "./jobs";

type Env = { readonly STRAIT_SIGNING_SECRET: string };

export default toCloudflareHandler((env: Env) => ({ jobs: [syncContact], secret: env.STRAIT_SIGNING_SECRET }));
