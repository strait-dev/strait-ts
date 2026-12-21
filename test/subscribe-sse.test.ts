import { describe, expect, test } from "bun:test";
import type {
  RunStreamEvent,
  RunStreamOpener,
} from "../src/composition/subscribe";
import { subscribeToRunStreaming } from "../src/composition/subscribe";
import { streamSse } from "../src/internal/http/stream-fetch";
import type { FetchLike } from "../src/runtime";

const HTTP_503 = /HTTP 503/u;

const ev = (
  id: string,
  extra: Record<string, unknown> = {}
): RunStreamEvent => ({
  id,
  type: "log",
  created_at: "2026-06-03T00:00:00Z",
  run_id: "run_1",
  ...extra,
});

/** Builds a ReadableStream that emits the given string chunks then closes. */
const streamOf = (chunks: readonly string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i] as string));
        i += 1;
      } else {
        controller.close();
      }
    },
  });
};

const fetchReturning =
  (chunks: readonly string[], status = 200): FetchLike =>
  () =>
    Promise.resolve(new Response(streamOf(chunks), { status }));

/**
 * A live-stream fixture: an AsyncIterable that emits the given events, then
 * either ends or rejects (to simulate a dropped connection). Built manually
 * (no async generator) to keep it dependency-free of an `await`.
 */
const liveStream = (
  events: readonly RunStreamEvent[],
  opts?: { readonly throwAfter?: boolean | undefined }
): AsyncIterable<RunStreamEvent> => {
  let i = 0;
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (i < events.length) {
          const value = events[i] as RunStreamEvent;
          i += 1;
          return Promise.resolve({ value, done: false });
        }
        if (opts?.throwAfter) {
          return Promise.reject(new Error("connection reset"));
        }
        return Promise.resolve({ value: undefined, done: true });
      },
    }),
  };
};

describe("streamSse", () => {
  test("yields parsed data frames and skips comments/keepalives", async () => {
    const fetchImpl = fetchReturning([
      'data: {"id":"e1","type":"log"}\n\n',
      ": keepalive\n\n",
      'event: log\ndata: {"id":"e2","type":"log"}\n\n',
    ]);

    const got: unknown[] = [];
    for await (const msg of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl,
    })) {
      got.push(msg);
    }

    expect(got).toEqual([
      { id: "e1", type: "log" },
      { id: "e2", type: "log" },
    ]);
  });

  test("reassembles a frame split across chunk boundaries", async () => {
    const fetchImpl = fetchReturning([
      'data: {"id":"',
      'e9","type":"log"}',
      "\n\n",
    ]);

    const got: unknown[] = [];
    for await (const msg of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl,
    })) {
      got.push(msg);
    }

    expect(got).toEqual([{ id: "e9", type: "log" }]);
  });

  test("throws on a non-OK response", async () => {
    const fetchImpl = fetchReturning([], 503);
    await expect(
      (async () => {
        for await (const _msg of streamSse({
          url: "http://localhost/stream",
          headers: {},
          fetchImpl,
        })) {
          // drain
        }
      })()
    ).rejects.toThrow(HTTP_503);
  });

  test("sends Accept: text/event-stream and the supplied auth headers", async () => {
    let capturedInit: RequestInit | undefined;
    const fetchImpl: FetchLike = (_url, init) => {
      capturedInit = init;
      return Promise.resolve(new Response(streamOf([]), { status: 200 }));
    };
    for await (const _msg of streamSse({
      url: "http://localhost/stream",
      headers: { Authorization: "Bearer t" },
      fetchImpl,
    })) {
      // drain
    }
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Accept).toBe("text/event-stream");
    expect(headers.Authorization).toBe("Bearer t");
  });

  test("joins multiple data: lines within one frame before parsing", async () => {
    // Two data: lines join with \n -> valid JSON object.
    const fetchImpl = fetchReturning(['data: {"a":1,\ndata: "b":2}\n\n']);
    const got: unknown[] = [];
    for await (const msg of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl,
    })) {
      got.push(msg);
    }
    expect(got).toEqual([{ a: 1, b: 2 }]);
  });

  test("normalises CRLF frame delimiters", async () => {
    const fetchImpl = fetchReturning(['data: {"id":"e1"}\r\n\r\n']);
    const got: unknown[] = [];
    for await (const msg of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl,
    })) {
      got.push(msg);
    }
    expect(got).toEqual([{ id: "e1" }]);
  });

  test("skips a non-JSON data frame without throwing", async () => {
    const fetchImpl = fetchReturning([
      "data: not-json\n\n",
      'data: {"id":"e2"}\n\n',
    ]);
    const got: unknown[] = [];
    for await (const msg of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl,
    })) {
      got.push(msg);
    }
    expect(got).toEqual([{ id: "e2" }]);
  });
});

describe("subscribeToRunStreaming", () => {
  test("backfills, streams live events, de-dupes, and stops on terminal", async () => {
    // Backfill page 0 -> one event; page 1 -> caught up. After the stream
    // closes and the run is terminal, final drain returns one more event.
    const eventPages: Array<{
      data: RunStreamEvent[];
      next_cursor?: string | undefined;
    }> = [
      { data: [ev("b1")], next_cursor: "c1" },
      { data: [], next_cursor: "c1" },
      { data: [ev("s3")], next_cursor: "c2" },
      { data: [] },
    ];
    let listCalls = 0;
    const listEvents = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve(eventPages[listCalls++] ?? { data: [] });

    // running on the first check, completed after the stream closes.
    let runCalls = 0;
    const getRun = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve({ status: runCalls++ === 0 ? "running" : "completed" });

    // Live stream yields two new events and re-sends b1 (must be de-duped).
    const openStream: RunStreamOpener = () =>
      liveStream([ev("s1"), ev("s2"), ev("b1")]);

    const got: string[] = [];
    for await (const event of subscribeToRunStreaming(
      openStream,
      listEvents,
      getRun,
      "run_1"
    )) {
      got.push(event.id);
    }

    expect(got).toEqual(["b1", "s1", "s2", "s3"]);
  });

  test("reconnects with a polling catchup when the stream drops mid-run", async () => {
    // Stream #1 throws after one event; backfill covers the gap; stream #2
    // delivers the rest; then terminal.
    let listCalls = 0;
    const listEvents = () => {
      listCalls += 1;
      // Always "caught up" (empty) so the test focuses on reconnect behavior.
      return Promise.resolve({ data: [] as RunStreamEvent[] });
    };
    let runCalls = 0;
    // Two terminal checks per reconnect cycle (pre-stream + post-stream):
    // stay running until after stream #2 delivers s2, then complete.
    const statuses = ["running", "running", "running", "completed"];
    const getRun = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve({ status: statuses[runCalls++] ?? "completed" });

    let streamCalls = 0;
    const openStream: RunStreamOpener = () => {
      streamCalls += 1;
      if (streamCalls === 1) {
        return liveStream([ev("s1")], { throwAfter: true });
      }
      return liveStream([ev("s2")]);
    };

    const got: string[] = [];
    for await (const event of subscribeToRunStreaming(
      openStream,
      listEvents,
      getRun,
      "run_1",
      { initialDelayMs: 1 }
    )) {
      got.push(event.id);
    }

    expect(got).toEqual(["s1", "s2"]);
    expect(streamCalls).toBe(2);
    expect(listCalls).toBeGreaterThan(0);
  });

  test("returns immediately when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const openStream: RunStreamOpener = () => liveStream([ev("x")]);

    const got: string[] = [];
    for await (const event of subscribeToRunStreaming(
      openStream,
      () => Promise.resolve({ data: [] }),
      () => Promise.resolve({ status: "running" }),
      "run_1",
      { signal: controller.signal }
    )) {
      got.push(event.id);
    }
    expect(got).toEqual([]);
  });

  test("de-dupes an event re-listed by backfill after the stream drops", async () => {
    // stream#1 yields s1 then drops; reconnect backfill re-lists s1 (+ new s2);
    // s1 must not be re-emitted.
    const pages: Array<{ data: RunStreamEvent[] }> = [
      { data: [] }, // initial backfill (caught up)
      { data: [ev("s1"), ev("s2")] }, // reconnect backfill re-lists s1
      { data: [] },
      { data: [] }, // final drain
    ];
    let listCalls = 0;
    const listEvents = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve(pages[listCalls++] ?? { data: [] });
    const statuses = ["running", "running", "completed"];
    let runCalls = 0;
    const getRun = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve({ status: statuses[runCalls++] ?? "completed" });
    let streamCalls = 0;
    const openStream: RunStreamOpener = () => {
      streamCalls += 1;
      return streamCalls === 1
        ? liveStream([ev("s1")], { throwAfter: true })
        : liveStream([]);
    };

    const got: string[] = [];
    for await (const e of subscribeToRunStreaming(
      openStream,
      listEvents,
      getRun,
      "run_1",
      { initialDelayMs: 1 }
    )) {
      got.push(e.id);
    }
    expect(got).toEqual(["s1", "s2"]);
  });

  test("drains events written between the last frame and terminal status", async () => {
    const pages: Array<{ data: RunStreamEvent[] }> = [
      { data: [] }, // initial backfill
      { data: [ev("s2")] }, // final drain after stream closes
      { data: [] },
    ];
    let listCalls = 0;
    const listEvents = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve(pages[listCalls++] ?? { data: [] });
    const statuses = ["running", "completed"];
    let runCalls = 0;
    const getRun = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve({ status: statuses[runCalls++] ?? "completed" });
    const openStream: RunStreamOpener = () => liveStream([ev("s1")]);

    const got: string[] = [];
    for await (const e of subscribeToRunStreaming(
      openStream,
      listEvents,
      getRun,
      "run_1"
    )) {
      got.push(e.id);
    }
    expect(got).toEqual(["s1", "s2"]);
  });

  test("falls back to polling when the SSE stream errors immediately", async () => {
    const pages: Array<{ data: RunStreamEvent[] }> = [
      { data: [ev("p1")] }, // initial backfill delivers via polling
      { data: [] },
      { data: [ev("p2")] }, // final drain
      { data: [] },
    ];
    let listCalls = 0;
    const listEvents = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve(pages[listCalls++] ?? { data: [] });
    const statuses = ["running", "completed"];
    let runCalls = 0;
    const getRun = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve({ status: statuses[runCalls++] ?? "completed" });
    // SSE never works — throws on open every time.
    const openStream: RunStreamOpener = () =>
      liveStream([], { throwAfter: true });

    const got: string[] = [];
    for await (const e of subscribeToRunStreaming(
      openStream,
      listEvents,
      getRun,
      "run_1",
      { initialDelayMs: 1 }
    )) {
      got.push(e.id);
    }
    expect(got).toEqual(["p1", "p2"]);
  });
});
