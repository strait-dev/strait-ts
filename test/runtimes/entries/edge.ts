// The core suite as an edge-runtime script, the runtime Vercel Edge Functions use: a fetch listener.
import { runCoreSuite } from "../suite";

type FetchEventLike = {
  readonly respondWith: (response: Promise<Response>) => void;
};

(
  globalThis as unknown as {
    readonly addEventListener: (
      type: "fetch",
      listener: (event: FetchEventLike) => void
    ) => void;
  }
).addEventListener("fetch", (event) => {
  event.respondWith(runCoreSuite().then((reports) => Response.json(reports)));
});
