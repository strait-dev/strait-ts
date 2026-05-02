import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useLLMStream } from "../src/sse/use-llm-stream";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useLLMStream", () => {
  test("accumulates text chunks and updates token count", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(
          makeSseStream([
            { chunk: "Hello", token_count: 1 },
            { chunk: ", ", token_count: 2 },
            { chunk: "world!", token_count: 3 },
          ]),
          { status: 200 }
        )
      )) as typeof fetch;

    const client = makeMockClient({}, { baseUrl: "https://api.test" });

    const { result } = renderHook(() => useLLMStream("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.chunks.length).toBeGreaterThanOrEqual(3), {
      timeout: 2000,
    });
    // First three chunks arrive in order
    expect(result.current.chunks.slice(0, 3)).toEqual(["Hello", ", ", "world!"]);
    // text starts with the accumulated content from the first batch
    expect(result.current.text).toContain("Hello, world!");
    // token count was updated from streamed events
    expect(result.current.tokenCount).toBeGreaterThanOrEqual(3);
  });

  test("isDone flag flips when a done event is observed", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(
          makeSseStream([{ chunk: "x" }, { done: true }]),
          { status: 200 }
        )
      )) as typeof fetch;

    const client = makeMockClient({}, { baseUrl: "https://api.test" });

    const { result } = renderHook(() => useLLMStream("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isDone).toBe(true), {
      timeout: 2000,
    });
  });

  test("starts with empty state when no chunks have arrived", async () => {
    let resolveStream: ((stream: ReadableStream<Uint8Array>) => void) | null =
      null;
    globalThis.fetch = ((_url: string) =>
      new Promise((resolve) => {
        resolveStream = (stream) =>
          resolve(new Response(stream, { status: 200 }));
      })) as typeof fetch;

    const client = makeMockClient({}, { baseUrl: "https://api.test" });

    const { result } = renderHook(() => useLLMStream("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    expect(result.current.text).toBe("");
    expect(result.current.chunks).toEqual([]);
    expect(result.current.isDone).toBe(false);
    expect(result.current.tokenCount).toBe(0);

    resolveStream?.(makeSseStream([]));
  });
});
