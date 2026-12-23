import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useRunLogs } from "../src/sse/use-run-logs";
import { makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useRunLogs", () => {
  test("reads the log events of GET /v2/runs/{run_id}/log-stream", async () => {
    const urls: string[] = [];
    const encoder = new TextEncoder();
    globalThis.fetch = ((url: string) => {
      urls.push(url);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const line of [
            { level: "info", message: "started", timestamp_unix_ms: 1 },
            { level: "warn", message: "slow", timestamp_unix_ms: 2 },
          ]) {
            controller.enqueue(
              encoder.encode(
                `event: log\ndata: ${JSON.stringify({ run_id: "run_1", ...line })}\n\n`
              )
            );
          }
          controller.close();
        },
      });
      return Promise.resolve(new Response(body, { status: 200 }));
    }) as typeof fetch;

    const { result } = renderHook(() => useRunLogs("run_1"), {
      wrapper: makeWrapper({ streams: { baseUrl: "https://api.test" } }),
    });

    await waitFor(() => expect(result.current.lines.length).toBe(2), {
      timeout: 2000,
    });
    expect(result.current.lines).toEqual([
      { level: "info", message: "started", timestampMs: 1 },
      { level: "warn", message: "slow", timestampMs: 2 },
    ]);
    expect(urls[0]).toBe("https://api.test/v2/runs/run_1/log-stream");
  });

  test("refuses a run id that cannot go into a path, and sends nothing", () => {
    let sent = 0;
    globalThis.fetch = (() => {
      sent += 1;
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as unknown as typeof fetch;
    const wrapper = makeWrapper({ streams: { baseUrl: "https://api.test" } });
    for (const runId of [".", "..", ""]) {
      const { result, unmount } = renderHook(() => useRunLogs(runId), {
        wrapper,
      });
      expect(result.current.error).toMatchObject({
        code: "strait.invalid_input",
        field: "runId",
      });
      unmount();
    }
    expect(sent).toBe(0);
  });

  test("stays idle without stream settings", () => {
    const { result } = renderHook(() => useRunLogs("run_1"), {
      wrapper: makeWrapper(),
    });
    expect(result.current.lines).toEqual([]);
    expect(result.current.isConnected).toBe(false);
  });
});
