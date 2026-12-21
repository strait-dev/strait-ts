// app/api/strait/route.ts
import { serve } from "@strait/ts/serve";

import { syncInventory } from "../_shared/sync-inventory";

// A Next.js App Router route takes a Web Request, so serve() is the handler, on the Node
// and the Edge runtime alike. It reads STRAIT_SIGNING_SECRET from the environment.
export const POST = serve({ jobs: [syncInventory] });
