import { serve } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";

const strait = serve({ jobs: [sendWelcomeEmail] });

export default { fetch: strait };
