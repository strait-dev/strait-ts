import { useCallback, useEffect, useRef, useState } from "react";

import type { SSEConnectionState } from "./use-sse";

/**
 * Options for the fetch-based SSE transport.
 */
export type UseFetchSSEOptions = {
  readonly headers?: Readonly<Record<string, string>>;
  readonly onMessage?: (data: unknown) => void;
  readonly maxRetries?: number;
  readonly initialRetryDelay?: number;
  readonly maxRetryDelay?: number;
  /**
   * Optional coalescing window in milliseconds. When set, multiple SSE
   * events that arrive within `coalesceMs` are batched into a single
   * React re-render (only the last event's data is committed). `0` or
   * `undefined` preserves the legacy per-event behavior.
   *
   * `onMessage` still fires for every event regardless of coalescing.
   */
  readonly coalesceMs?: number;
};

/**
 * Result from the fetch-based SSE hook.
 */
export type UseFetchSSEResult<T> = {
  readonly data: T | null;
  readonly isConnected: boolean;
  readonly connectionState: SSEConnectionState;
  readonly error: unknown;
  readonly retryCount: number;
  readonly close: () => void;
  readonly reconnect: () => void;
};

const BACKOFF_MULTIPLIER = 2;
const DATA_PREFIX = "data: ";

/** The data lines of one SSE event, joined; empty when the event has none. */
const eventData = (event: string): string => {
  let data = "";
  for (const line of event.split("\n")) {
    if (line.startsWith(DATA_PREFIX)) {
      data += line.slice(DATA_PREFIX.length);
    }
  }
  return data;
};

/**
 * Reads the stream to its end, or until the signal aborts, and hands the
 * data of each complete event to `onData`.
 */
const readEvents = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  onData: (data: string) => void
): Promise<void> => {
  const decoder = new TextDecoder();
  let buffer = "";
  let chunk = await reader.read();
  while (!(chunk.done || signal.aborted)) {
    buffer += decoder.decode(chunk.value, { stream: true });
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";
    for (const event of events) {
      const data = eventData(event);
      if (data) {
        onData(data);
      }
    }
    // biome-ignore lint/performance/noAwaitInLoops: a stream gives its chunks one after another
    chunk = await reader.read();
  }
};

/**
 * Internal hook that uses `fetch()` + `ReadableStream` for SSE.
 *
 * Unlike `EventSource`, fetch-based SSE supports custom headers
 * (including `Authorization`), making it suitable for token-based auth
 * without exposing credentials in URL query params.
 *
 * Trade-offs vs EventSource:
 * - Supports custom headers (Authorization, etc.)
 * - No built-in auto-reconnect (we implement it manually)
 * - No Last-Event-ID header support (we track it manually)
 */
export const useFetchSSE = <T = unknown>(
  url: string | null,
  options?: UseFetchSSEOptions
): UseFetchSSEResult<T> => {
  const [data, setData] = useState<T | null>(null);
  const [connectionState, setConnectionState] =
    useState<SSEConnectionState>("idle");
  const [error, setError] = useState<unknown>(null);
  const [retryCount, setRetryCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const retryCountRef = useRef(0);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const headersRef = useRef(options?.headers);
  const onMessageRef = useRef(options?.onMessage);
  const coalesceMsRef = useRef(options?.coalesceMs);
  const pendingDataRef = useRef<T | null>(null);
  const flushTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    headersRef.current = options?.headers;
    onMessageRef.current = options?.onMessage;
    coalesceMsRef.current = options?.coalesceMs;
  });

  const maxRetries = options?.maxRetries ?? 10;
  const initialRetryDelay = options?.initialRetryDelay ?? 1000;
  const maxRetryDelay = options?.maxRetryDelay ?? 30_000;

  const calculateRetryDelay = useCallback(
    (attempt: number): number => {
      const delay = Math.min(
        initialRetryDelay * BACKOFF_MULTIPLIER ** attempt,
        maxRetryDelay
      );
      return delay + delay * 0.3 * Math.random();
    },
    [initialRetryDelay, maxRetryDelay]
  );

  const cleanup = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
    if (flushTimeoutRef.current) {
      clearTimeout(flushTimeoutRef.current);
      flushTimeoutRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const commitData = useCallback((value: T) => {
    const coalesceMs = coalesceMsRef.current;
    if (!coalesceMs || coalesceMs <= 0) {
      setData(value);
      return;
    }
    pendingDataRef.current = value;
    if (flushTimeoutRef.current) {
      return;
    }
    flushTimeoutRef.current = setTimeout(() => {
      flushTimeoutRef.current = null;
      const pending = pendingDataRef.current;
      pendingDataRef.current = null;
      if (pending !== null) {
        setData(pending);
      }
    }, coalesceMs);
  }, []);

  const connect = useCallback(async () => {
    if (!url) {
      return;
    }

    cleanup();

    const controller = new AbortController();
    abortRef.current = controller;

    setConnectionState(
      retryCountRef.current > 0 ? "reconnecting" : "connecting"
    );

    try {
      const response = await fetch(url, {
        headers: {
          Accept: "text/event-stream",
          ...headersRef.current,
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`SSE HTTP error: ${response.status}`);
      }

      if (!response.body) {
        throw new Error("No response body for SSE stream");
      }

      retryCountRef.current = 0;
      setRetryCount(0);
      setConnectionState("connected");
      setError(null);

      await readEvents(response.body.getReader(), controller.signal, (raw) => {
        try {
          const parsed = JSON.parse(raw) as T;
          commitData(parsed);
          onMessageRef.current?.(parsed);
        } catch {
          commitData(raw as T);
          onMessageRef.current?.(raw);
        }
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        return;
      }

      setConnectionState("error");
      setError(err);

      if (retryCountRef.current < maxRetries) {
        const delay = calculateRetryDelay(retryCountRef.current);
        retryCountRef.current += 1;
        setRetryCount(retryCountRef.current);
        setConnectionState("reconnecting");

        retryTimeoutRef.current = setTimeout(() => {
          connect();
        }, delay);
      }
    }
  }, [url, maxRetries, calculateRetryDelay, cleanup, commitData]);

  const close = useCallback(() => {
    cleanup();
    setConnectionState("closed");
  }, [cleanup]);

  const reconnect = useCallback(() => {
    retryCountRef.current = 0;
    setRetryCount(0);
    setError(null);
    connect();
  }, [connect]);

  useEffect(() => {
    connect();
    return () => {
      cleanup();
    };
  }, [connect, cleanup]);

  return {
    data,
    isConnected: connectionState === "connected",
    connectionState,
    error,
    retryCount,
    close,
    reconnect,
  };
};
