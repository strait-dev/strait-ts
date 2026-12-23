/** T2 for React: wrong code that must not compile, each with a correct twin. See `type-tests/README.md`. */
import { useRealtimeTrigger, useRunStatus, useStraitConnection, useTriggerJob } from "@strait/react";

export const Cases = () => {
  const again = useTriggerJob();
  const live = useRealtimeTrigger("send-receipt");
  const status = useRunStatus("run_1");

  //! [react.use-trigger-job.unknown-slug] TS2322
  again.mutate({ /*!*/jobId: "send-recept", payload: { orderId: "1", email: "a@example.com" } });
  //= twin
  again.mutate({ jobId: "send-receipt", payload: { orderId: "1", email: "a@example.com" } });

  //! [react.use-trigger-job.wrong-input] TS2322
  again.mutate({ jobId: "send-receipt", payload: { /*!*/orderId: 1, email: "a@example.com" } });
  //= twin
  again.mutate({ jobId: "send-receipt", payload: { orderId: "1", email: "a@example.com" } });

  //! [react.use-realtime-trigger.wrong-input] TS2322
  live.trigger({ /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  live.trigger({ orderId: "1", email: "a@example.com" });

  //! [react.use-run-status.misspelled-output-field] TS2551
  const wrong = status.result?./*!*/receiptID;
  //= twin
  const right = status.result?.receiptId;

  //! [react.error.misspelled-field] TS2551
  const why = again.error?./*!*/requestID;
  //= twin
  const code = again.error?.requestId;

  //! [react.error.not-any-error] TS2339
  const field = status.error?./*!*/response;
  //= twin
  const message = status.error?.message;

  //! [react.use-strait-connection.old-interval] TS2353
  useStraitConnection({ /*!*/intervalMs: 1000 });
  //= twin
  useStraitConnection({ pollInterval: "1s" });

  return <p title={String(why ?? code ?? field ?? message)}>{String(wrong ?? right)}</p>;
};
