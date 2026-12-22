import { afterEach, describe, expect, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useFetchSSE } from "../src/sse/use-fetch-sse";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** A stream a test writes to, and the hook reads. */
const openStream = () => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start: (given) => {
      controller = given;
    },
  });
  globalThis.fetch = (() =>
    Promise.resolve(new Response(body))) as unknown as typeof fetch;
  return (text: string) => controller?.enqueue(new TextEncoder().encode(text));
};

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe("useFetchSSE", () => {
  test("coalesceMs renders once with the last event, and onMessage hears every one", async () => {
    const write = openStream();
    const heard: unknown[] = [];
    const rendered: unknown[] = [];
    const { result, unmount } = renderHook(() => {
      const state = useFetchSSE<number>("https://api.test/stream", {
        coalesceMs: 150,
        onMessage: (data) => heard.push(data),
      });
      rendered.push(state.data);
      return state;
    });
    await waitFor(() => expect(result.current.isConnected).toBe(true));
    write("data: 1\n\ndata: 2\n\ndata: 3\n\n");
    await wait(20);
    expect(heard).toEqual([1, 2, 3]);
    expect(result.current.data).toBeNull();
    await wait(180);
    expect(result.current.data).toBe(3);
    expect(rendered).not.toContain(1);
    expect(rendered).not.toContain(2);
    // The next events open a new window.
    write("data: 4\n\n");
    await wait(180);
    expect(result.current.data).toBe(4);
    unmount();
  });

  test("an event split over chunks, and in the middle of a character, arrives whole", async () => {
    const heard: unknown[] = [];
    const bytes = new TextEncoder().encode('data: {"t":"é"}\n\n');
    let step = 0;
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              if (step < bytes.length) {
                controller.enqueue(bytes.slice(step, step + 1));
                step += 1;
              }
            },
          })
        )
      )) as unknown as typeof fetch;
    const { unmount } = renderHook(() =>
      useFetchSSE("https://api.test/stream", {
        onMessage: (data) => heard.push(data),
      })
    );
    await waitFor(() => expect(heard).toEqual([{ t: "é" }]));
    unmount();
  });

  test("an answer with no body is an error", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(null, { status: 200 })
      )) as unknown as typeof fetch;
    const { result } = renderHook(() =>
      useFetchSSE("https://api.test/stream", { maxRetries: 0 })
    );
    await waitFor(() => expect(result.current.connectionState).toBe("error"));
    expect(String(result.current.error)).toContain("No response body");
  });
});
