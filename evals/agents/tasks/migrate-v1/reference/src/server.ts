import { serve } from "@strait/ts";
import { summarize, tagPost } from "./jobs";

export default { fetch: serve({ jobs: [summarize, tagPost] }) };
