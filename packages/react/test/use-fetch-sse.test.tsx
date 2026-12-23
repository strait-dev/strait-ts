import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import type { UseFetchSSEOptions } from "../src/sse/use-fetch-sse";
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
          makeSseStream(
            [{ status: "running" }, { status: "done" }],
            "stays open"
          ),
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
      fetched += 1;
      return Promise.resolve(new Response("", { status: 200 }));
    }) as typeof fetch;

    renderHook(() => useFetchSSE(null));
    expect(fetched).toBe(0);
  });

  test("emits error state and retries on HTTP failure", async () => {
    let attempts = 0;
    globalThis.fetch = ((_url: string) => {
      attempts += 1;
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
        new Response(makeSseStream([{ ping: 1 }], "stays open"), {
          status: 200,
        })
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
      attempts += 1;
      return Promise.resolve(
        new Response(makeSseStream([{ tick: attempts }], "stays open"), {
          status: 200,
        })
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
        new Response(makeSseStream([{ ok: true }], "stays open"), {
          status: 200,
        })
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

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** What the hook gives after a server gave these answers, one per request, the last one again and again. */
const afterAnswers = async (
  answers: readonly (() => Response)[],
  options?: UseFetchSSEOptions
) => {
  let requests = 0;
  globalThis.fetch = (() => {
    const answer = answers[Math.min(requests, answers.length - 1)];
    requests += 1;
    return Promise.resolve(answer?.());
  }) as unknown as typeof fetch;
  const { result, unmount } = renderHook(() =>
    useFetchSSE("https://api.test/stream", {
      initialRetryDelay: 1,
      maxRetryDelay: 1000,
      maxRetries: 3,
      ...options,
    })
  );
  await wait(80);
  const { data, connectionState, error } = result.current;
  unmount();
  return { data, connectionState, error, requests };
};

const text = (body: string) => () => new Response(body, { status: 200 });
const status = (code: number) => () => new Response(null, { status: code });

describe("the events of a stream", () => {
  test("[react-sse-multi-line] data over several lines keeps its line breaks", async () => {
    const seen = await afterAnswers([text("data: one\ndata: two\n\n")]);
    expect(seen.data).toBe("one\ntwo");
  });

  test("[react-sse-no-space] the space after the colon is optional", async () => {
    const seen = await afterAnswers([text('data:{"n":1}\n\n')]);
    expect(seen.data).toEqual({ n: 1 });
  });

  test("[react-sse-crlf] lines may end with CRLF", async () => {
    const seen = await afterAnswers([text('data: {"n":1}\r\n\r\n')]);
    expect(seen.data).toEqual({ n: 1 });
  });

  test("[react-sse-handler-throws] an onMessage that throws gets each message once, is printed, and the stream goes on", async () => {
    const printed = spyOn(console, "error").mockImplementation(() => undefined);
    const got: unknown[] = [];
    const bug = new Error("a bug of the user");
    const { data } = await afterAnswers(
      [text('data: {"n":1}\n\ndata: {"n":2}\n\n'), status(410)],
      {
        onMessage: (message) => {
          got.push(message);
          throw bug;
        },
      }
    );
    const lines = printed.mock.calls;
    printed.mockRestore();
    expect(got).toEqual([{ n: 1 }, { n: 2 }]);
    expect(data).toEqual({ n: 2 });
    expect(lines).toEqual([
      ["@strait/react: onMessage threw", bug],
      ["@strait/react: onMessage threw", bug],
    ]);
  });
});

describe("a stream that ends", () => {
  test("[react-sse-ended] is opened again, and is closed when the run has ended", async () => {
    const seen = await afterAnswers([
      text('data: {"n":1}\n\n'),
      text('data: {"n":2}\n\n'),
      status(410),
    ]);
    expect(seen).toEqual({
      data: { n: 2 },
      connectionState: "closed",
      error: null,
      requests: 3,
    });
  });

  test("is closed after maxRetries when no message comes", async () => {
    const seen = await afterAnswers([text(": nothing\n\n")], { maxRetries: 2 });
    expect(seen).toMatchObject({
      connectionState: "closed",
      error: null,
      requests: 3,
    });
  });

  test("is opened again and again while messages come", async () => {
    const seen = await afterAnswers([text("data: 1\n\n")], { maxRetries: 1 });
    expect(seen.requests).toBeGreaterThan(4);
  });

  test("is not opened again after the hook let go", async () => {
    const { requests } = await afterAnswers([text("data: 1\n\n")]);
    let later = 0;
    globalThis.fetch = (() => {
      later += 1;
      return Promise.resolve(text(": nothing\n\n")());
    }) as unknown as typeof fetch;
    await wait(30);
    expect(requests).toBeGreaterThan(1);
    expect(later).toBe(0);
  });
});

describe("a stream that is refused", () => {
  test("401, 403 and 404 are not tried again", async () => {
    for (const code of [401, 403, 404]) {
      // biome-ignore lint/performance/noAwaitInLoops: one server after the other
      const seen = await afterAnswers([status(code)]);
      expect(seen).toMatchObject({ connectionState: "error", requests: 1 });
      expect(seen.error).toMatchObject({
        code: "strait.http_status",
        status: code,
      });
    }
  });

  test("429 and 503 are tried again, and the last error stays", async () => {
    for (const code of [429, 503]) {
      // biome-ignore lint/performance/noAwaitInLoops: one server after the other
      const seen = await afterAnswers([status(code)], { maxRetries: 2 });
      expect(seen).toMatchObject({ connectionState: "error", requests: 3 });
    }
  });
});
