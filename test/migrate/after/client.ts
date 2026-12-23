import { createClient, StraitError } from "@strait/ts";
import { sendReceipt } from "./jobs";
import { approved } from "./workflows";

export const sendReceiptNow = async (
  orderId: string,
  email: string
): Promise<{ sentTo: string }> => {
  try {
    const run = await createClient().trigger(sendReceipt, { orderId, email });
    return await run.output({ timeout: "1m", pollInterval: "500ms" });
  } catch (error) {
    if (error instanceof StraitError) {
      console.error(error.message);
    }
    throw error;
  }
};

export const approve = async (orderId: string, by: string): Promise<void> => {
  await createClient().sendEvent(approved({ orderId }), { by });
};

export const follow = async (orderId: string, email: string): Promise<void> => {
  const run = await createClient().trigger(sendReceipt, { orderId, email });
  for await (const message of run.messages()) {
    console.log(message.runId, message.status);
  }
};
