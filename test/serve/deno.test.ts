import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

// Deno: Deno.serve(serve({ jobs })). Deno calls the handler with the Request and a ServeHandlerInfo; this
// suite calls it the same way. PR 5 runs the same handler under Deno.serve in Deno itself.
const mount = (options: ServeOptions): HostSend => {
  const handler: (
    request: Request,
    info: {
      readonly remoteAddr: { readonly hostname: string; readonly port: number };
    }
  ) => Promise<Response> = serve(options);
  return async (request) =>
    answerOf(
      await handler(request, {
        remoteAddr: { hostname: "127.0.0.1", port: 4242 },
      })
    );
};

hostSuite("Deno", { call: "SDK-009", refused: "SDK-027" }, (jobs, secret) =>
  mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Deno", "SDK-018", mount);
