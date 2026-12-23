import { type App, chargeCard, type checkout, countStock, orderApproved, sendReceipt } from "@shop/jobs";
import { createClient, type InputOf, type RunId } from "@strait/ts";

/** The type of the app gives `strait.app`. A call with a definition needs no type. */
const strait = createClient<App>();

/** Triggers the receipt of an order and waits for it. */
export const receiptOf = async (input: InputOf<typeof sendReceipt>) => {
  //=> [second-package.input] input: { orderId: string; email: string }
  const run = await strait.trigger(sendReceipt, input);
  const result = await run.output();
  //=> [client.trigger-and-wait] result: { receiptId: string }
  return result;
};

/** Starts a checkout with the type of the app alone: no code of the workflow comes into this package. */
export const startCheckout = async (input: InputOf<typeof checkout>) => {
  const run = await strait.app.workflows.checkout.trigger(input);
  return run.id;
};

/** Reads how a receipt run ended. */
export const readReceipt = async (runId: RunId) => {
  const run = strait.run(sendReceipt, runId);
  for await (const message of run.messages()) {
    const live = message.output;
    //=> [client.subscribe] live: { receiptId: string } | undefined
    if (live !== undefined) {
      return live;
    }
  }
  const result = await run.output();
  //=> [client.wait-for-run] result: { receiptId: string }
  return result;
};

/** Charges a card. The declared error of the job is a value here, with its data. */
export const charge = async (input: InputOf<typeof chargeCard>) => {
  const run = await strait.trigger(chargeCard, input, { idempotencyKey: `charge-${input.orderId}` });
  const ended = await run.result();
  if (ended.ok) {
    return ended.output;
  }
  if (ended.error._tag === "StraitError") {
    throw ended.error;
  }
  const { data } = ended.error;
  //=> [client.result.error-data] data: { last4: string }
  return data;
};

/** Asks for a count of the stock. The job has a batch, so a trigger may wait for others and give no run yet. */
export const askForCount = async (product: string) => {
  const triggered = await strait.trigger(countStock, { product });
  if (!triggered.started) {
    const waits = triggered.bufferedBy;
    //=> [client.trigger.held] waits: "batch" | "debounce"
    return waits;
  }
  const result = await triggered.output();
  //=> [client.trigger.held-output] result: { products: string[] }
  return result.products;
};

/** Accepts a large order. The payload is checked with the schema of the event. */
export const approve = async (orderId: string, by: string) => {
  const sent = await strait.sendEvent(orderApproved({ orderId }), { by });
  return sent.eventId;
};
