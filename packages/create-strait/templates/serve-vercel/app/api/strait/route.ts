import { serve } from "@strait/ts/serve";

import { app } from "../../../src/app.ts";

// In production serve() needs STRAIT_SIGNING_SECRET: `next build` fails without it. `npm run dev` runs without one.
// On Vercel the code version is the git commit of the deploy, with nothing to set.
export const POST = serve({ jobs: app.jobs, workflows: app.workflows });
