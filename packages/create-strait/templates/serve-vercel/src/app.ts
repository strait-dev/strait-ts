import { defineApp } from "@strait/ts";

import { summarize } from "./jobs.ts";

/** Everything this project runs. The handler and the register script read it: add each new job here. */
export const app = defineApp({ jobs: [summarize] });
