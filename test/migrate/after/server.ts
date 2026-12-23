import { defineJob, serve } from "@strait/ts";
import { verifyRequest } from "@strait/ts/serve";
import { z } from "zod";
import { chargeCard, importOrders, sendReceipt } from "./jobs";
import { checkout, thankCustomer } from "./workflows";

const signingSecret = process.env.STRAIT_SIGNING_SECRET ?? "whsec_dev";

const ping = defineJob(
  { slug: "ping", input: z.unknown() },
  async (_input, ctx) => ({ runId: ctx.runId })
);

const strait = serve({
  jobs: [sendReceipt, chargeCard, importOrders, ping],
  workflows: [checkout, thankCustomer],
  signingSecret,
});

export default {
  fetch: async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname === "/webhooks/strait") {
      await verifyRequest(request, signingSecret);
      return new Response(null, { status: 204 });
    }
    return strait(request);
  },
};
