import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useLLMStream } from "../src/sse/use-llm-stream";
import { makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const streams = {
  baseUrl: "https://api.test",
  headers: { Authorization: "Bearer session" },
};

const chunk = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "stream_chunk",
  chunk: text,
  stream_id: "default",
  timestamp: "2026-12-21T00:00:00Z",
  ...extra,
});

describe("useLLMStream", () => {
  test("reads GET /v2/runs/{run_id}/chunk-stream with the stream headers and joins the chunks", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      requests.push({ url, headers: new Headers(init?.headers) });
      return Promise.resolve(
        new Response(
          makeSseStream([
            chunk("Hello"),
            chunk(", "),
            chunk("world!", { done: true }),
          ]),
          { status: 200 }
        )
      );
    }) as typeof fetch;

    const { result } = renderHook(() => useLLMStream("run_1"), {
      wrapper: makeWrapper({ streams }),
    });

    await waitFor(() => expect(result.current.isDone).toBe(true), {
      timeout: 2000,
    });
    expect(result.current.chunks).toEqual(["Hello", ", ", "world!"]);
    expect(result.current.text).toBe("Hello, world!");
    expect(requests[0]?.url).toBe(
      "https://api.test/v2/runs/run_1/chunk-stream"
    );
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer session");
  });

  test("shows only the chunks of the stream it asks for", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(
          makeSseStream([
            chunk("tool", { stream_id: "tools" }),
            chunk("answer"),
            chunk("", { stream_id: "tools", done: true }),
          ]),
          { status: 200 }
        )
      )) as unknown as typeof fetch;

    const { result } = renderHook(
      () => useLLMStream("run_1", { streamId: "tools" }),
      { wrapper: makeWrapper({ streams }) }
    );

    await waitFor(() => expect(result.current.isDone).toBe(true), {
      timeout: 2000,
    });
    expect(result.current.text).toBe("tool");
  });

  test("refuses a run id that cannot go into a path, and sends nothing", () => {
    let sent = 0;
    globalThis.fetch = (() => {
      sent += 1;
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as unknown as typeof fetch;
    const wrapper = makeWrapper({ streams: { baseUrl: "https://api.test" } });
    for (const runId of [".", "..", ""]) {
      const { result, unmount } = renderHook(() => useLLMStream(runId), {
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
    let fetched = false;
    globalThis.fetch = (() => {
      fetched = true;
      return Promise.resolve(new Response(makeSseStream([])));
    }) as unknown as typeof fetch;

    const { result } = renderHook(() => useLLMStream("run_1"), {
      wrapper: makeWrapper(),
    });

    expect(result.current.text).toBe("");
    expect(result.current.chunks).toEqual([]);
    expect(result.current.isDone).toBe(false);
    expect(result.current.isConnected).toBe(false);
    expect(fetched).toBe(false);
  });
});
