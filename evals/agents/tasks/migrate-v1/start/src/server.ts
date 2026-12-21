import { createServeHandler } from "@strait/ts/serve";
import { summarize, tagPost } from "./jobs";

const handler = createServeHandler({
  signingSecret: process.env.STRAIT_SIGNING_SECRET!,
  jobs: [summarize, tagPost],
});

export default { fetch: (request: Request) => handler(request) };
