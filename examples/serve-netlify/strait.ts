// netlify/functions/strait.ts
import { serve } from "@strait/ts/serve";

import { syncInventory } from "../_shared/sync-inventory";

// Netlify Functions 2.0 take a Web Request and return a Response, so serve() is the function.
// It reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
export default serve({ jobs: [syncInventory] });

export const config = { path: "/api/strait" };
