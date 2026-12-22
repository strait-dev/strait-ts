import { createWorker } from "@strait/ts/worker";

import { jobs } from "./jobs.js";
import { tools } from "./tools.js";
import { workflows } from "./workflows.js";

/** The worker that runs the jobs, the workflows and the tools without an HTTP endpoint. */
export const makeShopWorker = () => createWorker({ jobs, workflows, tools, slots: 4 });
