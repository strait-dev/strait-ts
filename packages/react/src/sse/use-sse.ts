import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Result from the internal SSE hook.
 */
export type UseSSEResult<T> = {
  readonly data: T | null;
  readonly isConnected: boolean;
  readonly error: unknown;
};

/**
 * Internal hook that manages a Server-Sent Events connection.
 *
 * Creates an EventSource on mount, parses incoming events as JSON,
 * auto-reconnects with Last-Event-ID replay, and cleans up on unmount.
 * Pass `null` as `url` to disable the connection.
 *
 * @param url - The SSE endpoint URL, or `null` to disable.
 * @param options - Optional EventSource configuration.
 * @returns The latest parsed event data, connection status, and errors.
 */
export const useSSE = <T = unknown>(
  url: string | null,
  options?: { readonly withCredentials?: boolean },
): UseSSEResult<T> => {
  const [data, setData] = useState<T | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const lastEventIdRef = useRef<string | undefined>(undefined);

  const connect = useCallback(() => {
    if (!url) {
      return;
    }

    const separator = url.includes("?") ? "&" : "?";
    const fullUrl = lastEventIdRef.current
      ? `${url}${separator}lastEventId=${encodeURIComponent(lastEventIdRef.current)}`
      : url;

    const es = new EventSource(fullUrl, {
      withCredentials: options?.withCredentials,
    });

    es.onopen = () => {
      setIsConnected(true);
      setError(null);
    };

    es.onmessage = (event) => {
      if (event.lastEventId) {
        lastEventIdRef.current = event.lastEventId;
      }

      try {
        const parsed = JSON.parse(event.data as string) as T;
        setData(parsed);
      } catch {
        // Non-JSON events are ignored
      }
    };

    es.onerror = () => {
      setIsConnected(false);
      setError(new Error("SSE connection error"));
      es.close();

      // Auto-reconnect after 3 seconds
      setTimeout(() => {
        if (eventSourceRef.current === es) {
          connect();
        }
      }, 3000);
    };

    eventSourceRef.current = es;
  }, [url, options?.withCredentials]);

  useEffect(() => {
    connect();

    return () => {
      const es = eventSourceRef.current;
      if (es) {
        es.close();
        eventSourceRef.current = null;
      }
      setIsConnected(false);
    };
  }, [connect]);

  return { data, isConnected, error };
};
