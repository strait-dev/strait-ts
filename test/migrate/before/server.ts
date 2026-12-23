import type { JobContext } from "strait-ts-0.7.2";
import { serve, verifyRequest } from "strait-ts-0.7.2";
import { chargeCard, importOrders, sendReceipt, thankCustomer } from "./jobs";
import { checkout } from "./workflows";

const secret = process.env.STRAIT_SIGNING_SECRET ?? "whsec_dev";

/** A job without defineJob: Strait calls it as it is. */
const ping = {
  slug: "ping",
  run: (_input: unknown, ctx: JobContext) => ({
    runId: ctx.runId,
    job: ctx.jobId,
  }),
};

const strait = serve({
  jobs: [sendReceipt, chargeCard, importOrders, thankCustomer, ping],
  workflows: [checkout],
  secret,
});

export default {
  fetch: async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname === "/webhooks/strait") {
      await verifyRequest(request, secret);
      return new Response(null, { status: 204 });
    }
    return strait(request);
  },
};
