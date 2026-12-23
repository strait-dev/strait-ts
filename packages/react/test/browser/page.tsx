/**
 * The page of the browser test (`test/browser/react.test.ts` at the root): an app that follows the docs of
 * {@link StraitProvider}. It holds only the session of its user, and calls Strait through a route of its own server.
 */
import { createClient, StraitError } from "@strait/ts";
import { createRoot } from "react-dom/client";

import {
  StraitProvider,
  useLLMStream,
  useRealtimeTrigger,
  useRunStatus,
} from "../../src/index";

const session = document.documentElement.dataset.session ?? "";
const baseUrl = `${location.origin}/api/strait`;
const headers = { authorization: `Bearer ${session}` };
const client = createClient({ apiUrl: baseUrl, headers });
const streams = { baseUrl, headers };

/** A client with a key does not start in a page. */
const refusal = (): string => {
  try {
    createClient({ apiUrl: baseUrl, apiKey: session });
    return "accepted";
  } catch (error) {
    return error instanceof StraitError ? `${error.code} ${error.field}` : "";
  }
};

const Run = ({ runId }: { readonly runId: string }) => {
  const { run, status, result, error } = useRunStatus(runId);
  const { text, isDone } = useLLMStream(runId);
  return (
    <>
      <p id="read">{run?.id}</p>
      <p id="status">{status}</p>
      <p id="result">{JSON.stringify(result)}</p>
      <p id="text">{text}</p>
      <p id="done">{String(isDone)}</p>
      <p id="error">{error ? String(error) : ""}</p>
    </>
  );
};

const App = () => {
  const { trigger, run, runId, error } = useRealtimeTrigger("job_1");
  return (
    <>
      <button onClick={() => trigger({ sku: "ABC" })} type="button">
        Start
      </button>
      <p id="refusal">{refusal()}</p>
      <p id="live">{run?.status}</p>
      <p id="trigger-error">{error ? String(error) : ""}</p>
      {runId !== null && <Run runId={runId} />}
    </>
  );
};

const root = document.querySelector("#root");
if (root !== null) {
  createRoot(root).render(
    <StraitProvider client={client} streams={streams}>
      <App />
    </StraitProvider>
  );
}
