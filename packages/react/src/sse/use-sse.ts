import type { StraitError } from "@strait/ts";
import { useCallback, useEffect, useRef, useState } from "react";

import { hookError } from "../errors";
import { hearMessage } from "./message";
import { useFetchSSE } from "./use-fetch-sse";

/** Granular SSE connection state. */
export type SSEConnectionState =
  "idle" | "connecting" | "connected" | "reconnecting" | "error" | "closed";

/**
 * Result from the internal SSE hook.
 */
export type UseSSEResult<T> = {
  /** The latest parsed event data, or `null` before the first event. */
  readonly data: T | null;
  /** Whether the connection is currently open. */
  readonly isConnected: boolean;
  /** Granular connection state for UI indicators. */
  readonly connectionState: SSEConnectionState;
  /** The last error, if any. */
  readonly error: StraitError | null;
  /** Number of reconnection attempts since last successful connection. */
  readonly retryCount: number;
  /** Manually close the connection. */
  readonly close: () => void;
  /** Manually reconnect (resets retry counter). */
  readonly reconnect: () => void;
};

/**
 * Options for {@link useSSE}.
 */
export type UseSSEOptions = {
  /** Pass `true` to send cookies with the request (EventSource only). */
  readonly withCredentials?: boolean;
  /**
   * Named event types to listen for in addition to the default `message` event.
   * E.g. `["status", "log", "progress"]`. Only supported with EventSource transport.
   */
  readonly eventTypes?: readonly string[];
  /** Called once for every incoming event. When it throws, the error is printed and the stream goes on. */
  readonly onMessage?: (data: unknown) => void;
  /**
   * Maximum number of reconnection attempts in a row before giving up. With
   * `transport: "fetch"` the count starts again when a message arrives, and
   * a stream that the server ended counts as well.
   */
  readonly maxRetries?: number;
  /** Initial retry delay in milliseconds. */
  readonly initialRetryDelay?: number;
  /** Maximum retry delay in milliseconds. */
  readonly maxRetryDelay?: number;
  /**
   * Custom headers to send with the SSE request.
   *
   * Only supported with `transport: "fetch"`. EventSource does not support
   * custom headers. Use this for Authorization header-based auth instead
   * of passing tokens as query params.
   *
   * @example
   * ```ts
   * useSSE(url, {
   *   transport: "fetch",
   *   headers: { Authorization: `Bearer ${token}` },
   * });
   * ```
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * SSE transport mechanism.
   *
   * - `"eventsource"` (default): Uses native `EventSource` API. Supports
   *   `withCredentials` and named event types, but not custom headers.
   * - `"fetch"`: Uses `fetch()` + `ReadableStream`. Supports custom
   *   headers (including `Authorization`) but not named event types.
   *
   * @default "eventsource"
   */
  readonly transport?: "eventsource" | "fetch";
};

const DEFAULT_MAX_RETRIES = 10;
const DEFAULT_INITIAL_RETRY_DELAY = 1000;
const DEFAULT_MAX_RETRY_DELAY = 30_000;
const BACKOFF_MULTIPLIER = 2;

/**
 * Internal hook that manages a Server-Sent Events connection.
 *
 * Features:
 * - Exponential backoff with jitter on reconnection
 * - Last-Event-ID replay for seamless recovery
 * - Named event type support (not just `message`)
 * - Manual `close()` and `reconnect()` controls
 * - Granular connection state for UI indicators
 * - Proper cleanup of timers on unmount
 *
 * Pass `null` as `url` to disable the connection.
 *
 * @param url - The SSE endpoint URL, or `null` to disable.
 * @param options - Connection configuration.
 * @returns Connection state, data, controls, and error info.
 */
export const useSSE = <T = unknown>(
  url: string | null,
  options?: UseSSEOptions
): UseSSEResult<T> => {
  const transport = options?.transport ?? "eventsource";

  // Fetch-based transport: delegate entirely to useFetchSSE
  const fetchResult = useFetchSSE<T>(
    transport === "fetch" ? url : null,
    transport === "fetch"
      ? {
          headers: options?.headers,
          onMessage: options?.onMessage,
          maxRetries: options?.maxRetries,
          initialRetryDelay: options?.initialRetryDelay,
          maxRetryDelay: options?.maxRetryDelay,
        }
      : undefined
  );

  // EventSource transport: use the implementation below
  const esUrl = transport === "eventsource" ? url : null;

  const [data, setData] = useState<T | null>(null);
  const [connectionState, setConnectionState] =
    useState<SSEConnectionState>("idle");
  const [error, setError] = useState<StraitError | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const eventSourceRef = useRef<EventSource | null>(null);
  const lastEventIdRef = useRef<string | undefined>(undefined);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);
  const onMessageRef = useRef(options?.onMessage);
  const eventTypesRef = useRef(options?.eventTypes);
  const withCredentialsRef = useRef(options?.withCredentials);

  useEffect(() => {
    onMessageRef.current = options?.onMessage;
    eventTypesRef.current = options?.eventTypes;
    withCredentialsRef.current = options?.withCredentials;
  });

  const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
  const initialRetryDelay =
    options?.initialRetryDelay ?? DEFAULT_INITIAL_RETRY_DELAY;
  const maxRetryDelay = options?.maxRetryDelay ?? DEFAULT_MAX_RETRY_DELAY;

  const calculateRetryDelay = useCallback(
    (attempt: number): number => {
      const delay = Math.min(
        initialRetryDelay * BACKOFF_MULTIPLIER ** attempt,
        maxRetryDelay
      );
      const jitter = delay * 0.3 * Math.random();
      return delay + jitter;
    },
    [initialRetryDelay, maxRetryDelay]
  );

  const cleanup = useCallback(() => {
    if (retryTimeoutRef.current) {
      clearTimeout(retryTimeoutRef.current);
      retryTimeoutRef.current = null;
    }
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    if (!esUrl) {
      return;
    }

    cleanup();
    setConnectionState(
      retryCountRef.current > 0 ? "reconnecting" : "connecting"
    );

    const separator = esUrl.includes("?") ? "&" : "?";
    const fullUrl = lastEventIdRef.current
      ? `${esUrl}${separator}lastEventId=${encodeURIComponent(lastEventIdRef.current)}`
      : esUrl;

    const es = new EventSource(fullUrl, {
      withCredentials: withCredentialsRef.current,
    });

    eventSourceRef.current = es;

    es.onopen = () => {
      retryCountRef.current = 0;
      setRetryCount(0);
      setConnectionState("connected");
      setError(null);
    };

    const handleEvent = (event: MessageEvent) => {
      if (event.lastEventId) {
        lastEventIdRef.current = event.lastEventId;
      }

      hearMessage<T>(event.data as string, setData, onMessageRef.current);
    };

    es.onmessage = handleEvent;

    if (eventTypesRef.current) {
      for (const eventType of eventTypesRef.current) {
        es.addEventListener(eventType, handleEvent as EventListener);
      }
    }

    es.onerror = () => {
      setConnectionState(
        es.readyState === EventSource.CLOSED ? "error" : "reconnecting"
      );

      // Only manually reconnect if EventSource is fully closed
      // (browser won't auto-reconnect in CLOSED state)
      if (es.readyState === EventSource.CLOSED) {
        es.close();

        if (retryCountRef.current < maxRetries) {
          const delay = calculateRetryDelay(retryCountRef.current);
          retryCountRef.current += 1;
          setRetryCount(retryCountRef.current);

          retryTimeoutRef.current = setTimeout(() => {
            connect();
          }, delay);
        } else {
          setConnectionState("error");
          setError(
            hookError(
              "strait.transport",
              `The stream could not be opened after ${maxRetries} attempts`
            )
          );
        }
      }
      // If readyState is CONNECTING, the browser will auto-reconnect
    };
  }, [esUrl, maxRetries, calculateRetryDelay, cleanup]);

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

  // Return fetch transport result when active, otherwise EventSource result
  if (transport === "fetch") {
    return fetchResult;
  }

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
