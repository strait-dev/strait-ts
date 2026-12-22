import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useSSE } from "../src/sse/use-sse";
import { makeSseStream } from "./helpers";

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEventSource) {
    globalThis.EventSource = originalEventSource;
  } else {
    Reflect.deleteProperty(globalThis, "EventSource");
  }
});

describe("useSSE", () => {
  test("routes to fetch transport when transport: 'fetch'", async () => {
    let fetchCalled = 0;
    globalThis.fetch = ((_url: string) => {
      fetchCalled += 1;
      return Promise.resolve(
        new Response(makeSseStream([{ status: "ok" }], "stays open"), {
          status: 200,
        })
      );
    }) as typeof fetch;

    const { result } = renderHook(() =>
      useSSE<{ status: string }>("https://api.test/stream", {
        transport: "fetch",
      })
    );

    await waitFor(() => expect(result.current.isConnected).toBe(true));
    expect(fetchCalled).toBeGreaterThan(0);
    expect(result.current.data).toEqual({ status: "ok" });
  });

  test("routes to EventSource transport by default", async () => {
    let constructed = 0;
    let lastUrl = "";
    class FakeES {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readonly url: string;
      readyState: number = FakeES.CONNECTING;
      onopen: ((this: FakeES) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        constructed += 1;
        lastUrl = url;
        this.url = url;
        queueMicrotask(() => {
          this.readyState = FakeES.OPEN;
          this.onopen?.();
          this.onmessage?.(
            new MessageEvent("message", {
              data: JSON.stringify({ tick: 1 }),
            })
          );
        });
      }
      readonly listened: string[] = [];
      addEventListener(type: string) {
        this.listened.push(type);
      }
      close() {
        this.readyState = FakeES.CLOSED;
      }
    }
    (globalThis as Record<string, unknown>).EventSource =
      FakeES as unknown as typeof EventSource;

    const { result } = renderHook(() =>
      useSSE<{ tick: number }>("https://api.test/stream")
    );

    await waitFor(() => expect(constructed).toBe(1));
    await waitFor(() => expect(result.current.isConnected).toBe(true));
    expect(lastUrl).toBe("https://api.test/stream");
    await waitFor(() => expect(result.current.data).toEqual({ tick: 1 }));
  });

  test("does not connect when url is null", () => {
    let fetched = 0;
    globalThis.fetch = ((..._args: unknown[]) => {
      fetched += 1;
      return Promise.resolve(new Response("", { status: 200 }));
    }) as typeof fetch;

    const { result } = renderHook(() => useSSE(null, { transport: "fetch" }));

    expect(fetched).toBe(0);
    expect(result.current.isConnected).toBe(false);
  });
});
