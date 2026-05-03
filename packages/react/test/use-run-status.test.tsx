import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useRunStatus } from "../src/sse/use-run-status";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useRunStatus", () => {
  test("seeds from query and merges SSE updates", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(
          makeSseStream([
            { status: "running", progress: 25 },
            { status: "completed", progress: 100, output: { ok: true } },
          ]),
          { status: 200 }
        )
      )) as typeof fetch;

    const client = makeMockClient(
      {
        getV1RunsByRunID: () =>
          Promise.resolve({ status: "queued", progress: 0 }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.status).toBe("completed"), {
      timeout: 2000,
    });
    expect(result.current.progress).toBe(100);
    expect(result.current.output).toEqual({ ok: true });
  });

  test("isStreaming mirrors SSE isConnected", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(makeSseStream([{ status: "running" }]), { status: 200 })
      )) as typeof fetch;

    const client = makeMockClient(
      {
        getV1RunsByRunID: () => Promise.resolve({ status: "queued" }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isStreaming).toBe(true));
  });

  test("falls back to query data when SSE has not produced anything yet", async () => {
    let resolveStream: ((stream: ReadableStream<Uint8Array>) => void) | null =
      null;
    globalThis.fetch = ((_url: string) =>
      new Promise((resolve) => {
        resolveStream = (stream) =>
          resolve(new Response(stream, { status: 200 }));
      })) as typeof fetch;

    const client = makeMockClient(
      {
        getV1RunsByRunID: () =>
          Promise.resolve({ status: "queued", progress: 5 }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useRunStatus("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.status).toBe("queued"));
    expect(result.current.progress).toBe(5);

    // resolve the stream so unmount cleans up cleanly
    resolveStream?.(makeSseStream([]));
  });
});
