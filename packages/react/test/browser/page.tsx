/**
 * The page of the browser test (`test/browser/react.test.ts` at the root): an app that follows the docs of
 * `createHooks`. It has the type of the app and the cookie of its user, and calls the browser route of its own server.
 */
import { createClient, StraitError } from "@strait/ts";
import { createRoot } from "react-dom/client";
import type { App as ShopApp } from "../../../../test/browser/app";
import { createHooks } from "../../src/index";

const { useLLMStream, useRunStatus, useTrigger } = createHooks<ShopApp>();

/** A client with a key does not start in a page. */
const refusal = (): string => {
  try {
    createClient({ apiUrl: location.origin, apiKey: "any" });
    return "accepted";
  } catch (error) {
    return error instanceof StraitError ? `${error.code} ${error.field}` : "";
  }
};

const Run = ({ runId }: { readonly runId: string }) => {
  const { run, connection, error } = useRunStatus("checkout", runId);
  const { text, isDone } = useLLMStream("checkout", runId);
  return (
    <>
      <p id="read">{run?.id}</p>
      <p id="status">{run?.status}</p>
      <p id="total">{run?.output?.total}</p>
      <p id="run-error">{run?.error?.type}</p>
      <p id="connection">{connection}</p>
      <p id="text">{text}</p>
      <p id="done">{String(isDone)}</p>
      <p id="error">{error?.code}</p>
    </>
  );
};

const App = () => {
  const { trigger, run, runId, connection, error } = useTrigger("checkout");
  const denied = useTrigger("payroll");
  const foreign = useRunStatus("checkout", location.hash.slice(1) || null);
  return (
    <>
      <button onClick={() => trigger({ sku: "ABC" })} type="button">
        Start
      </button>
      <button onClick={() => denied.trigger({ sku: "ABC" })} type="button">
        Denied
      </button>
      <p id="refusal">{refusal()}</p>
      <p id="live">{run?.status}</p>
      <p id="live-connection">{connection}</p>
      <p id="trigger-error">{error?.code}</p>
      <p id="denied">{denied.error?.code}</p>
      <p id="foreign">{foreign.error?.code}</p>
      {runId !== null && <Run runId={runId} />}
    </>
  );
};

const root = document.querySelector("#root");
if (root !== null) {
  createRoot(root).render(<App />);
}
