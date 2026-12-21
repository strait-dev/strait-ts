import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useRunStatus } from "../src/sse/use-run-status";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useRunStatus", () => {
  test("seeds from GET /v2/runs/{run_id} and follows the run's stream through the client to its result", async () => {
    let reads = 0;
    const client = makeMockClient(
      {
        "runs.get": () => {
          reads += 1;
          return Promise.resolve(
            reads === 1
              ? { id: "run_1", status: "queued" }
              : { id: "run_1", status: "completed", result: { ok: true } }
          );
        },
      },
      {
        messages: {
          run_1: [
            { type: "status_change", status: "running" },
            {
              type: "status_change",
              status: "completed",
              result: { ok: true },
            },
          ],
        },
      }
    );

    const { result } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.status).toBe("completed"));
    expect(result.current.result).toEqual({ ok: true });
    expect(client.subscribed).toEqual(["run_1"]);
    // The run is read again once it ended, for its result.
    await waitFor(() =>
      expect(result.current.run?.result).toEqual({ ok: true })
    );
    await waitFor(() => expect(result.current.isStreaming).toBe(false));
  });

  test("gives the run's error once it failed", async () => {
    const client = makeMockClient(
      {
        "runs.get": () =>
          Promise.resolve({ id: "run_1", status: "failed", error: "boom" }),
      },
      {
        messages: {
          run_1: [{ type: "status_change", status: "failed", error: "boom" }],
        },
      }
    );
    const { result } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.runError).toBe("boom"));
    expect(result.current.status).toBe("failed");
  });

  test("streams while the run goes on, falls back to the read run, and lets the stream go on unmount", async () => {
    const client = makeMockClient({
      "runs.get": () => Promise.resolve({ id: "run_1", status: "queued" }),
    });
    const { result, unmount } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.status).toBe("queued"));
    expect(result.current.isStreaming).toBe(true);
    unmount();
    expect(client.released).toEqual(["run_1"]);
  });
});
