import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

// Deno: Deno.serve(serve({ jobs })). Deno calls the handler with the Request and a ServeHandlerInfo; this
// suite calls it the same way. PR 5 runs the same handler under Deno.serve in Deno itself.
hostSuite("Deno", { call: "SDK-009", refused: "SDK-027" }, (jobs, secret) => {
  const handler: (
    request: Request,
    info: {
      readonly remoteAddr: { readonly hostname: string; readonly port: number };
    }
  ) => Promise<Response> = serve({ jobs, secret });
  return async (request) =>
    answerOf(
      await handler(request, {
        remoteAddr: { hostname: "127.0.0.1", port: 4242 },
      })
    );
});
