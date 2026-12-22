import { type checkout, OrderApproved, orderApproved, type sendReceipt } from "@shop/jobs";
import { createClient, type InputOf, JobId, type RunId, WorkflowId } from "@strait/ts";

const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env["STRAIT_API_KEY"] ?? "" });

/** Triggers the receipt of an order and waits for it. */
export const receiptOf = async (input: InputOf<typeof sendReceipt>) => {
  //=> [second-package.input] input: { orderId: string; email: string }
  const run = await client.triggerAndWait({ path: { job_id: JobId("job_1") }, body: { payload: input } });
  const { result } = run;
  //=> [client.trigger-and-wait] result: { receiptId: string } | undefined
  return result;
};

/** Starts a checkout. */
export const startCheckout = async (input: InputOf<typeof checkout>) => {
  const started = await client.workflows.trigger({
    path: { workflow_id: WorkflowId("wf_1") },
    body: { payload: input },
  });
  return started;
};

/** Reads how a receipt run ended. */
export const readReceipt = async (runId: RunId) => {
  const { result } = await client.waitForRun(runId);
  //=> [client.wait-for-run] result: { receiptId: string } | undefined
  for await (const message of client.subscribe(runId)) {
    const live = message.result;
    //=> [client.subscribe] live: { receiptId: string } | undefined
    return live ?? result;
  }
  return result;
};

/** Accepts a large order. The schema of the event is checked by hand: today's `events.send` takes any payload. */
export const approve = async (orderId: string, by: string) => {
  const sent = await client.events.send({
    body: { key: orderApproved(orderId), payload: OrderApproved.parse({ by }) },
  });
  return sent.event_id;
};
