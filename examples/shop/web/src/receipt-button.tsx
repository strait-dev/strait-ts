import type { InputOf } from "@strait/ts";
import { useRealtimeTrigger, useRunStatus, useTriggerJob } from "@strait/react";
import type { sendReceipt } from "@shop/jobs";

/** Sends the receipt of an order and shows where its run stands. */
export const ReceiptButton = ({ order }: { readonly order: InputOf<typeof sendReceipt> }) => {
  const { trigger, run, isLoading } = useRealtimeTrigger("job_receipt");
  const live = run?.result;
  //=> [react.use-realtime-trigger] live: { receiptId: string } | undefined
  return (
    <button disabled={isLoading} onClick={() => trigger(order)} type="button">
      {live === undefined ? "Send the receipt" : "Sent"}
    </button>
  );
};

/** Shows the receipt of a run. */
export const ReceiptOf = ({ runId }: { readonly runId: string }) => {
  const { result, status } = useRunStatus(runId);
  //=> [react.use-run-status] result: { receiptId: string } | undefined
  return <p>{result === undefined ? status : "The receipt is sent"}</p>;
};

/** Sends the receipt again and keeps no run. */
export const SendAgain = ({ order }: { readonly order: InputOf<typeof sendReceipt> }) => {
  const again = useTriggerJob();
  const { data } = again;
  //=> [react.use-trigger-job.data] type NonNullable<typeof data>["idempotency_hit"] is boolean
  return (
    <button onClick={() => again.mutate({ jobId: "job_receipt", payload: order })} type="button">
      {data === undefined ? "Send again" : "Sent"}
    </button>
  );
};
