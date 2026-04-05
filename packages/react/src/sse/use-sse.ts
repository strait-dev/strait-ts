import { useCallback, useEffect, useRef, useState } from "react";

/** Granular SSE connection state. */
export type SSEConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  | "closed";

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
  readonly error: unknown;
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
  /** Pass `true` to send cookies with the request. */
  readonly withCredentials?: boolean;
  /**
   * Named event types to listen for in addition to the default `message` event.
   * E.g. `["status", "log", "progress"]`.
   */
  readonly eventTypes?: readonly string[];
  /** Called on every incoming event (before state update). */
  readonly onMessage?: (data: unknown) => void;
  /** Maximum number of reconnection attempts before giving up. */
  readonly maxRetries?: number;
  /** Initial retry delay in milliseconds. */
  readonly initialRetryDelay?: number;
  /** Maximum retry delay in milliseconds. */
  readonly maxRetryDelay?: number;
};

const DEFAULT_MAX_RETRIES = 10;
const DEFAULT_INITIAL_RETRY_DELAY = 1000;
const DEFAULT_MAX_RETRY_DELAY = 30000;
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
  options?: UseSSEOptions,
): UseSSEResult<T> => {
  const [data, setData] = useState<T | null>(null);
  const [connectionState, setConnectionState] =
    useState<SSEConnectionState>("idle");
  const [error, setError] = useState<unknown>(null);
  const [retryCount, setRetryCount] = useState(0);

  const eventSourceRef = useRef<EventSource | null>(null);
  const lastEventIdRef = useRef<string | undefined>(undefined);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);

  const maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
  const initialRetryDelay =
    options?.initialRetryDelay ?? DEFAULT_INITIAL_RETRY_DELAY;
  const maxRetryDelay = options?.maxRetryDelay ?? DEFAULT_MAX_RETRY_DELAY;

  const calculateRetryDelay = useCallback(
    (attempt: number): number => {
      const delay = Math.min(
        initialRetryDelay * BACKOFF_MULTIPLIER ** attempt,
        maxRetryDelay,
      );
      const jitter = delay * 0.3 * Math.random();
      return delay + jitter;
    },
    [initialRetryDelay, maxRetryDelay],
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
    if (!url) {
      return;
    }

    cleanup();
    setConnectionState(
      retryCountRef.current > 0 ? "reconnecting" : "connecting",
    );

    const separator = url.includes("?") ? "&" : "?";
    const fullUrl = lastEventIdRef.current
      ? `${url}${separator}lastEventId=${encodeURIComponent(lastEventIdRef.current)}`
      : url;

    const es = new EventSource(fullUrl, {
      withCredentials: options?.withCredentials,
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

      try {
        const parsed = JSON.parse(event.data as string) as T;
        setData(parsed);
        options?.onMessage?.(parsed);
      } catch {
        // Non-JSON events are passed as raw strings
        setData(event.data as T);
        options?.onMessage?.(event.data);
      }
    };

    es.onmessage = handleEvent;

    // Register named event listeners
    if (options?.eventTypes) {
      for (const eventType of options.eventTypes) {
        es.addEventListener(eventType, handleEvent as EventListener);
      }
    }

    es.onerror = () => {
      setConnectionState(
        es.readyState === EventSource.CLOSED ? "error" : "reconnecting",
      );

      // Only manually reconnect if EventSource is fully closed
      // (browser won't auto-reconnect in CLOSED state)
      if (es.readyState === EventSource.CLOSED) {
        es.close();

        if (retryCountRef.current < maxRetries) {
          const delay = calculateRetryDelay(retryCountRef.current);
          retryCountRef.current++;
          setRetryCount(retryCountRef.current);

          retryTimeoutRef.current = setTimeout(() => {
            connect();
          }, delay);
        } else {
          setConnectionState("error");
          setError(
            new Error(
              `SSE connection failed after ${maxRetries} attempts`,
            ),
          );
        }
      }
      // If readyState is CONNECTING, the browser will auto-reconnect
    };
  }, [
    url,
    options?.withCredentials,
    options?.eventTypes?.join(","),
    options?.onMessage,
    maxRetries,
    calculateRetryDelay,
    cleanup,
  ]);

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
