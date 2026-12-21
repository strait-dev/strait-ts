// The core suite as a Workers module: workerd runs it inside a fetch, with no nodejs_compat flag.
import { runCoreSuite } from "../suite";

export default {
  fetch: async (): Promise<Response> => Response.json(await runCoreSuite()),
};
