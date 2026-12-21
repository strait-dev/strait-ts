import { serve } from "@strait/ts/serve";
import { summarize, tagPost } from "./jobs";

export default { fetch: serve({ jobs: [summarize, tagPost] }) };
