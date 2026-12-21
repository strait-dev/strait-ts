import { serve } from "@strait/ts/serve";
import { sendWelcomeEmail } from "./jobs";

const strait = serve({ jobs: [sendWelcomeEmail] });

export default { fetch: strait };
