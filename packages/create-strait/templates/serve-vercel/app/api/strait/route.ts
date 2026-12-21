import { serve } from "@strait/ts/serve";

import { jobs } from "../../../src/jobs";

// A route handler takes a Web Request, so serve() is the handler. It reads STRAIT_SIGNING_SECRET from the
// environment and refuses to start without it outside development. On Vercel, the code version is the git commit
// of the deploy (VERCEL_GIT_COMMIT_SHA) and the URL of the build is VERCEL_URL, with nothing to set.
export const POST = serve({ jobs });
