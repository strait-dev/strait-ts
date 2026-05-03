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
  options?: UseFetchSSEOptions,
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

  useEffect(() => {
    headersRef.current = options?.headers;
    onMessageRef.current = options?.onMessage;
  });

  const maxRetries = options?.maxRetries ?? 10;
  const initialRetryDelay = options?.initialRetryDelay ?? 1000;
  const maxRetryDelay = options?.maxRetryDelay ?? 30000;

  const calculateRetryDelay = useCallback(
    (attempt: number): number => {
      const delay = Math.min(
        initialRetryDelay * BACKOFF_MULTIPLIER ** attempt,
        maxRetryDelay,
      );
      return delay + delay * 0.3 * Math.random();
    },
    [initialRetryDelay, maxRetryDelay],
  );

  const cleanup = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const connect = useCallback(async () => {
    if (!url) {
      return;
    }

    cleanup();

    const controller = new AbortController();
    abortRef.current = controller;

    setConnectionState(
      retryCountRef.current > 0 ? "reconnecting" : "connecting",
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

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();

        if (done || controller.signal.aborted) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const event of events) {
          if (!event.trim()) {
            continue;
          }

          const lines = event.split("\n");
          let eventData = "";

          for (const line of lines) {
            if (line.startsWith("data: ")) {
              eventData += line.slice(6);
            }
          }

          if (eventData) {
            try {
              const parsed = JSON.parse(eventData) as T;
              setData(parsed);
              onMessageRef.current?.(parsed);
            } catch {
              setData(eventData as T);
              onMessageRef.current?.(eventData);
            }
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        return;
      }

      setConnectionState("error");
      setError(err);

      if (retryCountRef.current < maxRetries) {
        const delay = calculateRetryDelay(retryCountRef.current);
        retryCountRef.current++;
        setRetryCount(retryCountRef.current);
        setConnectionState("reconnecting");

        retryTimeoutRef.current = setTimeout(() => {
          connect();
        }, delay);
      }
    }
  }, [url, maxRetries, calculateRetryDelay, cleanup]);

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
