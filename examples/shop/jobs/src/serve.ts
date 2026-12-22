import { serve } from "@strait/ts/serve";

import { jobs } from "./jobs.js";
import { workflows } from "./workflows.js";

/** The HTTP endpoint: Strait calls it to run the jobs and the workflows. */
export const handler = serve({ jobs, workflows });
