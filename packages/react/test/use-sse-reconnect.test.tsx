/** How `useSSE` keeps an `EventSource` open: events, ids, retries, and what a person may close or open again. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useSSE } from "../src/sse/use-sse";

/** An `EventSource` that a test drives by hand. */
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static made: FakeEventSource[] = [];
  readonly url: string;
  readonly withCredentials: boolean;
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly named = new Map<string, (event: MessageEvent) => void>();

  constructor(url: string, init?: { withCredentials?: boolean }) {
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    FakeEventSource.made.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.named.set(type, listener);
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }

  message(data: string, lastEventId = "") {
    this.onmessage?.(new MessageEvent("message", { data, lastEventId }));
  }

  /** The browser lost the connection: it tries again by itself, or gave up. */
  fail(gaveUp: boolean) {
    this.readyState = gaveUp
      ? FakeEventSource.CLOSED
      : FakeEventSource.CONNECTING;
    this.onerror?.();
  }
}

const original = globalThis.EventSource;
const URL = "https://api.test/stream";

beforeEach(() => {
  FakeEventSource.made = [];
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
});

afterEach(() => {
  if (original) {
    globalThis.EventSource = original;
  } else {
    Reflect.deleteProperty(globalThis, "EventSource");
  }
});

const last = (): FakeEventSource => {
  const source = FakeEventSource.made.at(-1);
  if (source === undefined) {
    throw new Error("no EventSource was opened");
  }
  return source;
};

const FAST = { initialRetryDelay: 1, maxRetryDelay: 2 } as const;

describe("useSSE over EventSource", () => {
  test("gives JSON parsed and other text as it is, to the state and to onMessage", () => {
    const heard: unknown[] = [];
    const { result } = renderHook(() =>
      useSSE(URL, { onMessage: (data) => heard.push(data) })
    );
    expect(result.current.connectionState).toBe("connecting");
    act(() => last().open());
    act(() => last().message('{"n":1}'));
    expect(result.current.data).toEqual({ n: 1 });
    act(() => last().message("plain text"));
    expect(result.current.data).toBe("plain text");
    expect(heard).toEqual([{ n: 1 }, "plain text"]);
  });

  test("hears the named events it was asked for, and sends cookies when told", () => {
    const { result } = renderHook(() =>
      useSSE(URL, { eventTypes: ["status"], withCredentials: true })
    );
    expect(last().withCredentials).toBe(true);
    expect([...last().named.keys()]).toEqual(["status"]);
    act(() =>
      last().named.get("status")?.(new MessageEvent("status", { data: '"up"' }))
    );
    expect(result.current.data).toBe("up");
  });

  test("leaves a connection the browser is opening again alone", () => {
    const { result } = renderHook(() => useSSE(URL, FAST));
    act(() => last().open());
    act(() => last().fail(false));
    expect(result.current.connectionState).toBe("reconnecting");
    expect(result.current.retryCount).toBe(0);
    expect(FakeEventSource.made).toHaveLength(1);
    act(() => last().open());
    expect(result.current.isConnected).toBe(true);
  });

  test("opens a closed connection again after the last event it had, and counts from 0 once open", async () => {
    const { result } = renderHook(() => useSSE(`${URL}?run=1`, FAST));
    act(() => last().open());
    act(() => last().message("1", "id/7"));
    act(() => last().fail(true));
    expect(result.current.retryCount).toBe(1);
    await waitFor(() => expect(FakeEventSource.made).toHaveLength(2));
    expect(last().url).toBe(`${URL}?run=1&lastEventId=id%2F7`);
    act(() => last().open());
    expect(result.current).toMatchObject({
      isConnected: true,
      retryCount: 0,
      error: null,
      // The data stays on the screen while the connection comes back.
      data: 1,
    });
  });

  test("gives up after maxRetries with an error, and reconnect starts over", async () => {
    const { result } = renderHook(() =>
      useSSE(URL, { ...FAST, maxRetries: 1 })
    );
    act(() => last().fail(true));
    await waitFor(() => expect(FakeEventSource.made).toHaveLength(2));
    act(() => last().fail(true));
    expect(result.current.connectionState).toBe("error");
    expect(String(result.current.error)).toContain("after 1 attempts");
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 15)));
    expect(FakeEventSource.made).toHaveLength(2);
    act(() => result.current.reconnect());
    expect(FakeEventSource.made).toHaveLength(3);
    expect(result.current).toMatchObject({
      connectionState: "connecting",
      error: null,
      retryCount: 0,
    });
  });

  test("close and an unmount close the connection and stop a retry that waits", async () => {
    const first = renderHook(() => useSSE(URL, FAST));
    act(() => last().fail(true));
    act(() => first.result.current.close());
    expect(first.result.current.connectionState).toBe("closed");
    const second = renderHook(() => useSSE(URL, FAST));
    const source = last();
    act(() => source.open());
    second.unmount();
    expect(source.readyState).toBe(FakeEventSource.CLOSED);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(FakeEventSource.made).toHaveLength(2);
  });
});

test("an onMessage that throws gets each message once, and the data stays parsed", () => {
  const printed = spyOn(console, "error").mockImplementation(() => undefined);
  const got: unknown[] = [];
  const { result, unmount } = renderHook(() =>
    useSSE(URL, {
      onMessage: (message) => {
        got.push(message);
        throw new Error("a bug of the user");
      },
    })
  );
  act(() => last().message('{"n":1}'));
  const lines = printed.mock.calls.length;
  printed.mockRestore();
  expect(got).toEqual([{ n: 1 }]);
  expect(result.current.data).toEqual({ n: 1 });
  expect(lines).toBe(1);
  unmount();
});
