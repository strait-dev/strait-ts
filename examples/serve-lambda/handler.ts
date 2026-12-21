import { toLambdaHandler } from "@strait/ts/serve/lambda";

import { syncInventory } from "../_shared/sync-inventory";

// Works behind API Gateway (REST and HTTP APIs) and Lambda function URLs.
// It reads STRAIT_SIGNING_SECRET from the environment and refuses to start without it.
export const handler = toLambdaHandler({ jobs: [syncInventory] });
