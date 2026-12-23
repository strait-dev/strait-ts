import type { sendReceipt } from "@shop/jobs";
import type { InputOf } from "@strait/ts";

import { useRunStatus, useTrigger, useTriggerJob } from "./hooks.js";

type Order = InputOf<typeof sendReceipt>;

/** Sends the receipt of an order and shows where its run stands. */
export const ReceiptButton = ({ order }: { readonly order: Order }) => {
  const { trigger, run, isLoading, error } = useTrigger("send-receipt");
  const live = run?.output;
  //=> [react.use-trigger] live: { receiptId: string } | undefined
  return (
    <button disabled={isLoading} onClick={() => trigger(order)} type="button">
      {error?.message ??
        (live === undefined ? "Send the receipt" : `Sent: ${live.receiptId}`)}
    </button>
  );
};

/** Shows the receipt of a run. */
export const ReceiptOf = ({ runId }: { readonly runId: string }) => {
  const { run, connection } = useRunStatus("send-receipt", runId);
  const output = run?.output;
  //=> [react.use-run-status] output: { receiptId: string } | undefined
  return (
    <p aria-busy={connection === "reconnecting"}>
      {output?.receiptId ?? run?.status}
    </p>
  );
};

/** Charges a card. A declared error of the job is known by its type; every other failure is one plain sentence. */
export const ChargeOf = ({ runId }: { readonly runId: string }) => {
  const { run } = useRunStatus("charge-card", runId);
  const failure = run?.error?.type;
  //=> [react.run-error.type] failure: "card_declined" | "strait.run_failed" | "strait.invalid_output" | undefined
  return (
    <p>
      {failure === "card_declined"
        ? "Your card was declined."
        : (run?.error?.message ?? run?.status)}
    </p>
  );
};

/** Sends the receipt again and follows no run. */
export const SendAgain = ({ order }: { readonly order: Order }) => {
  const again = useTriggerJob();
  const { data } = again;
  //=> [react.use-trigger-job.data] type NonNullable<typeof data>["id"] is string
  return (
    <button
      onClick={() => again.mutate({ job: "send-receipt", input: order })}
      type="button"
    >
      {data === undefined ? "Send again" : "Sent"}
    </button>
  );
};
