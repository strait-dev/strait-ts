/** T2 for React: wrong code that must not compile, each with a correct twin. See `type-tests/README.md`. */
import type { App } from "@shop/jobs";
import { sendReceipt } from "@shop/jobs";
import {
  createHooks,
  StraitProvider,
  useLLMStream,
  useSSE,
  useStraitConnection,
} from "@strait/react";
import { createClient } from "@strait/ts";
import { createBrowserRoute } from "@strait/ts/browser-route";

const hooks = createHooks<App>();
const order = { orderId: "1", email: "a@example.com" };

export const Cases = () => {
  const again = hooks.useTriggerJob();
  const live = hooks.useTrigger("send-receipt");
  const status = hooks.useRunStatus("send-receipt", "run_1");
  const charge = hooks.useRunStatus("charge-card", "run_1");
  const plain = createHooks();

  //! [react.create-hooks.no-app-type] TS2339
  const none = plain./*!*/useTrigger;
  //= twin
  const some = hooks.useTrigger;

  //! [react.create-hooks.api-key] TS2353
  createHooks<App>({ /*!*/apiKey: "sk_1" });
  //= twin
  createHooks<App>({ url: "/api/strait/browser" });

  //! [react.use-trigger.unknown-slug] TS2345
  hooks.useTrigger(/*!*/"send-recept");
  //= twin
  hooks.useTrigger("send-receipt");

  //! [react.use-trigger.wrong-input] TS2322
  live.trigger({ /*!*/orderId: 1, email: "a@example.com" });
  //= twin
  live.trigger({ orderId: "1", email: "a@example.com" });

  //! [react.use-trigger.missing-input] TS2741
  live.trigger(/*!*/{ orderId: "1" });
  //= twin
  live.trigger({ orderId: "1", email: "a@example.com" });

  //! [react.use-trigger.extra-input] TS2561
  live.trigger({ ...order, /*!*/emial: "a@example.com" });
  //= twin
  live.trigger({ ...order, email: "a@example.com" });

  //! [react.use-trigger-job.unknown-slug] TS2820
  again.mutate({ /*!*/job: "send-recept", input: order });
  //= twin
  again.mutate({ job: "send-receipt", input: order });

  //! [react.use-trigger-job.wrong-input] TS2322
  again.mutate({
    job: "send-receipt",
    input: { /*!*/orderId: 1, email: "a@example.com" },
  });
  //= twin
  again.mutate({
    job: "send-receipt",
    input: { orderId: "1", email: "a@example.com" },
  });

  //! [react.use-trigger-job.old-payload] TS2353
  again.mutate({ job: "send-receipt", /*!*/payload: order });
  //= twin
  again.mutate({ job: "send-receipt", input: order });

  //! [react.use-run-status.unknown-slug] TS2345
  hooks.useRunStatus(/*!*/"send-recept", "run_1");
  //= twin
  hooks.useRunStatus("send-receipt", "run_1");

  //! [react.use-run-status.id-alone] TS2554
  hooks./*!*/useRunStatus("send-receipt");
  //= twin
  hooks.useRunStatus("send-receipt", null);

  //! [react.use-run-status.misspelled-output-field] TS2551
  const wrong = status.run?.output?./*!*/receiptID;
  //= twin
  const right = status.run?.output?.receiptId;

  //! [react.use-run-status.output-before-check] TS18048
  const early = status.run && /*!*/status.run.output.receiptId;
  //= twin
  const later = status.run?.output?.receiptId;

  //! [react.use-run-status.undeclared-error] TS2367
  const isLate = /*!*/charge.run?.error?.type === "card_expired";
  //= twin
  const isDeclined = charge.run?.error?.type === "card_declined";

  //! [react.use-run-status.old-run-error] TS2339
  const old = status./*!*/runError;
  //= twin
  const now = status.run?.error;

  //! [react.use-llm-stream.unknown-slug] TS2345
  hooks.useLLMStream(/*!*/"send-recept", "run_1");
  //= twin
  hooks.useLLMStream("send-receipt", "run_1");

  //! [react.connection.misspelled] TS2367
  const isOpen = /*!*/live.connection === "conected";
  //= twin
  const isConnected = live.connection === "connected";

  //! [react.use-llm-stream.old-connected] TS2339
  const oldOpen = useLLMStream("run_1")./*!*/isConnected;
  //= twin
  const open = useLLMStream("run_1").connection;

  //! [react.use-sse.wrong-duration] TS2322
  useSSE("/events", { /*!*/maxRetryDelay: "30 seconds" });
  //= twin
  useSSE("/events", { maxRetryDelay: "30s" });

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

  const values = [
    none,
    some,
    wrong,
    right,
    early,
    later,
    isLate,
    isDeclined,
    old,
    now,
    isOpen,
    isConnected,
    oldOpen,
    open,
  ];
  return <p title={String(why ?? code ?? field ?? message)}>{values.length}</p>;
};

const client = createClient();

export const Provided = () => {
  //! [react.provider.old-base-url] TS2353
  const wrong = (
    <StraitProvider client={client} streams={{ /*!*/baseUrl: "/api/proxy" }}>
      {null}
    </StraitProvider>
  );
  //= twin
  const right = (
    <StraitProvider client={client} streams={{ url: "/api/proxy" }}>
      {null}
    </StraitProvider>
  );
  return [wrong, right];
};

export const routes = () => {
  //! [browser-route.no-authorize] TS2741
  createBrowserRoute(/*!*/{ allow: [sendReceipt] });
  //= twin
  createBrowserRoute({ allow: [sendReceipt], authorize: () => false });

  //! [browser-route.no-allow] TS2741
  createBrowserRoute(/*!*/{ authorize: () => true });
  //= twin
  createBrowserRoute({ allow: [], authorize: () => true });

  //! [browser-route.slug-in-allow] TS2322
  createBrowserRoute({ allow: [/*!*/"send-receipt"], authorize: () => false });
  //= twin
  createBrowserRoute({ allow: [sendReceipt], authorize: () => false });

  //! [browser-route.authorize-gives-a-user] TS2322
  createBrowserRoute({
    allow: [sendReceipt],
    authorize: () => /*!*/({ userId: "u_1" }),
  });
  //= twin
  createBrowserRoute({ allow: [sendReceipt], authorize: () => true });

  //! [browser-route.misspelled-input] TS2551
  createBrowserRoute({
    allow: [sendReceipt],
    authorize: ({ input }) => input./*!*/orderID === "1",
  });
  //= twin
  createBrowserRoute({
    allow: [sendReceipt],
    authorize: ({ input }) => input.orderId === "1",
  });

  //! [browser-route.not-an-allowed-slug] TS2367
  createBrowserRoute({
    allow: [sendReceipt],
    authorize: ({ slug }) => /*!*/slug === "charge-card",
  });
  //= twin
  createBrowserRoute({
    allow: [sendReceipt],
    authorize: ({ slug }) => slug === "send-receipt",
  });
};
