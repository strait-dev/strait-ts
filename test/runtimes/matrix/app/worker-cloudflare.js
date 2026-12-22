import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { optionsFrom } from "./definitions.js";

export default toCloudflareHandler(optionsFrom);
