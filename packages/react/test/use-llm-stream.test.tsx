import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useLLMStream } from "../src/sse/use-llm-stream";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useLLMStream", () => {
  test("accumulates text chunks exactly once and tracks token count", async () => {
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

    await waitFor(() => expect(result.current.chunks.length).toBe(3), {
      timeout: 2000,
    });
    expect(result.current.chunks).toEqual(["Hello", ", ", "world!"]);
    expect(result.current.text).toBe("Hello, world!");
    expect(result.current.tokenCount).toBe(3);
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
