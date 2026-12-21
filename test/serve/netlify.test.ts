import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

// Netlify Functions (v2): `export default serve({ jobs })`; Netlify calls it with the Request and a context.
hostSuite(
  "Netlify",
  { call: "SDK-004", refused: "SDK-022" },
  (jobs, secret) => {
    const handler: (
      request: Request,
      context: { readonly site: { readonly id: string } }
    ) => Promise<Response> = serve({
      jobs,
      secret,
    });
    return async (request) =>
      answerOf(await handler(request, { site: { id: "site_1" } }));
  }
);
