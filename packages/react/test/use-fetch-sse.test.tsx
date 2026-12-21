import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useFetchSSE } from "../src/sse/use-fetch-sse";
import { makeSseStream } from "./helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useFetchSSE", () => {
  test("connects, parses chunks, and reaches connected state", async () => {
    globalThis.fetch = ((_url: string, _init?: RequestInit) =>
      Promise.resolve(
        new Response(
          makeSseStream([{ status: "running" }, { status: "done" }]),
          {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }
        )
      )) as typeof fetch;

    const { result } = renderHook(() =>
      useFetchSSE<{ status: string }>("https://api.test/stream")
    );

    await waitFor(() => expect(result.current.isConnected).toBe(true), {
      timeout: 2000,
    });
    await waitFor(() =>
      expect(result.current.data).toEqual({ status: "done" })
    );
  });

  test("does not fetch when url is null", () => {
    let fetched = 0;
    globalThis.fetch = ((..._args: unknown[]) => {
      fetched++;
      return Promise.resolve(new Response("", { status: 200 }));
    }) as typeof fetch;

    renderHook(() => useFetchSSE(null));
    expect(fetched).toBe(0);
  });

  test("emits error state and retries on HTTP failure", async () => {
    let attempts = 0;
    globalThis.fetch = ((_url: string) => {
      attempts++;
      return Promise.resolve(new Response("nope", { status: 500 }));
    }) as typeof fetch;

    const { result, unmount } = renderHook(() =>
      useFetchSSE("https://api.test/stream", {
        maxRetries: 2,
        initialRetryDelay: 5,
        maxRetryDelay: 10,
      })
    );

    await waitFor(() => expect(attempts).toBeGreaterThanOrEqual(1));
    await waitFor(() => {
      expect(["error", "reconnecting"]).toContain(
        result.current.connectionState
      );
    });
    unmount();
  });

  test("aborts in-flight request on unmount", async () => {
    let signal: AbortSignal | undefined;
    let aborted = false;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise(() => undefined);
    }) as typeof fetch;

    const { unmount } = renderHook(() =>
      useFetchSSE("https://api.test/stream")
    );

    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(aborted).toBe(true);
  });

  test("close() transitions connectionState to 'closed'", async () => {
    globalThis.fetch = ((_url: string, _init?: RequestInit) =>
      Promise.resolve(
        new Response(makeSseStream([{ ping: 1 }]), { status: 200 })
      )) as typeof fetch;

    const { result } = renderHook(() => useFetchSSE("https://api.test/stream"));

    await waitFor(() => expect(result.current.isConnected).toBe(true));
    act(() => {
      result.current.close();
    });
    expect(result.current.connectionState).toBe("closed");
  });

  test("reconnect() resets retry counter and re-attempts", async () => {
    let attempts = 0;
    globalThis.fetch = ((_url: string) => {
      attempts++;
      return Promise.resolve(
        new Response(makeSseStream([{ tick: attempts }]), { status: 200 })
      );
    }) as typeof fetch;

    const { result } = renderHook(() => useFetchSSE("https://api.test/stream"));
    await waitFor(() => expect(result.current.isConnected).toBe(true));
    const before = attempts;

    act(() => {
      result.current.reconnect();
    });

    await waitFor(() => expect(attempts).toBeGreaterThan(before));
    expect(result.current.retryCount).toBe(0);
  });

  test("forwards custom headers", async () => {
    let captured: HeadersInit | undefined;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      captured = init?.headers;
      return Promise.resolve(
        new Response(makeSseStream([{ ok: true }]), { status: 200 })
      );
    }) as typeof fetch;

    renderHook(() =>
      useFetchSSE("https://api.test/stream", {
        headers: { Authorization: "Bearer abc" },
      })
    );

    await waitFor(() => expect(captured).toBeDefined());
    expect(captured).toMatchObject({ Authorization: "Bearer abc" });
  });
});
