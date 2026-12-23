import { errorLink, JobId, StraitError } from "strait-ts-0.7.2";
import { createClientFromEnv } from "strait-ts-0.7.2/node";

const SEND_RECEIPT = JobId("job_01HX8BQNP4");

export const sendReceiptNow = async (
  orderId: string,
  email: string
): Promise<unknown> => {
  const client = createClientFromEnv();
  try {
    const run = await client.triggerAndWait(
      { path: { job_id: SEND_RECEIPT }, body: { payload: { orderId, email } } },
      { timeoutMs: 60_000, intervalMs: 500 }
    );
    return run.result;
  } catch (error) {
    if (error instanceof StraitError) {
      console.error(error.message, errorLink(error.code));
    }
    throw error;
  }
};

export const approve = async (orderId: string, by: string): Promise<void> => {
  await createClientFromEnv().events.send({
    body: { key: `order.${orderId}.approved`, payload: { by } },
  });
};

export const follow = async (orderId: string, email: string): Promise<void> => {
  const client = createClientFromEnv();
  const run = await client.jobs.trigger({
    path: { job_id: SEND_RECEIPT },
    body: { payload: { orderId, email } },
  });
  if (run.id !== undefined) {
    for await (const message of client.subscribe(run.id)) {
      console.log(message.run_id, message.status);
    }
  }
};
