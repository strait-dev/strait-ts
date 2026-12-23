import type { StraitError } from "@strait/ts";
import { useCallback, useEffect, useRef, useState } from "react";

// Built into this package, so the client and the hooks read a stream the same way.
import { makeSseParser } from "../../../../src/client/sse-parser";
import { hookError, streamError } from "../errors";
import { hearMessage } from "./message";
import type { SSEConnectionState } from "./use-sse";

type HeaderRecord = Readonly<Record<string, string>>;
type StreamHeaders =
  HeaderRecord | (() => HeaderRecord | Promise<HeaderRecord>);

/**
 * Options for the fetch-based SSE transport, with its times in milliseconds.
 */
export type UseFetchSSEOptions = {
  /** What is wrong with an answer that is a success, if anything. */
  readonly checkOpen?: (response: Response) => StraitError | undefined;
  /** Headers of each request, or a function that gives them at each request. */
  readonly headers?: StreamHeaders;
  /** Whether nothing comes after this message: the stream is `closed` then, and not opened again. */
  readonly isLast?: (data: unknown) => boolean;
  /** The error of an answer that is no success. Left out, only the status is told. */
  readonly readFailure?: (response: Response) => Promise<StraitError>;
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
  readonly connection: SSEConnectionState;
  readonly error: StraitError | null;
  readonly retryCount: number;
  readonly close: () => void;
  readonly reconnect: () => void;
};

const BACKOFF_MULTIPLIER = 2;
/** The server says that there is nothing to follow: the run has ended (410), or no content (204). */
const NOTHING_TO_FOLLOW: ReadonlySet<number> = new Set([204, 410]);

/** Whether the server refused in a way that a new try does not change, such as 401, 403 or 404. */
const isRefused = ({ status }: StraitError): boolean =>
  status !== undefined &&
  status >= 400 &&
  status < 500 &&
  status !== 408 &&
  status !== 429;

/** The body of the stream, or `undefined` when there is nothing to follow. */
const openStream = async (
  url: string,
  headers: HeaderRecord | undefined,
  signal: AbortSignal,
  options: UseFetchSSEOptions | undefined
): Promise<ReadableStream<Uint8Array> | undefined> => {
  const response = await fetch(url, {
    headers: { Accept: "text/event-stream", ...headers },
    signal,
  });
  if (NOTHING_TO_FOLLOW.has(response.status)) {
    return;
  }
  if (!response.ok) {
    if (options?.readFailure !== undefined) {
      throw await options.readFailure(response);
    }
    throw hookError(
      "strait.http_status",
      `The stream answered ${response.status}`,
      { status: response.status }
    );
  }
  const problem = options?.checkOpen?.(response);
  if (problem !== undefined) {
    await response.body?.cancel();
    throw problem;
  }
  if (!response.body) {
    throw hookError("strait.transport", "The stream has no body", {
      status: response.status,
    });
  }
  return response.body;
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
  const parse = makeSseParser();
  let chunk = await reader.read();
  while (!(chunk.done || signal.aborted)) {
    for (const { data } of parse(
      decoder.decode(chunk.value, { stream: true })
    )) {
      // The message before may have been the last one.
      if (data !== "" && !signal.aborted) {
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
 * - No built-in auto-reconnect: the hook opens the stream again after an
 *   error and after its end, with a pause that grows until a message comes.
 *   It stops at an answer that a new try does not change (401, 403, 404),
 *   and is `closed` when there is nothing to follow (410, 204)
 * - No Last-Event-ID header: the streams of Strait replay no message
 */
export const useFetchSSE = <T = unknown>(
  url: string | null,
  options?: UseFetchSSEOptions
): UseFetchSSEResult<T> => {
  const [data, setData] = useState<T | null>(null);
  const [connection, setConnection] = useState<SSEConnectionState>("idle");
  const [error, setError] = useState<StraitError | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const retryCountRef = useRef(0);
  const retryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optionsRef = useRef(options);
  const pendingDataRef = useRef<T | null>(null);
  const flushTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    optionsRef.current = options;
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
    const coalesceMs = optionsRef.current?.coalesceMs;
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

  /** Opens the stream again after a pause; `false` when the retries are used up. */
  const retryLater = useCallback(
    (open: () => void): boolean => {
      if (retryCountRef.current >= maxRetries) {
        return false;
      }
      const delay = calculateRetryDelay(retryCountRef.current);
      retryCountRef.current += 1;
      setRetryCount(retryCountRef.current);
      setConnection("reconnecting");
      retryTimeoutRef.current = setTimeout(open, delay);
      return true;
    },
    [maxRetries, calculateRetryDelay]
  );

  /** Shows why a stream ended, and opens it again unless the server refused it. */
  const endStream = useCallback(
    (failure: StraitError | undefined, open: () => void) => {
      if (failure === undefined) {
        if (!retryLater(open)) {
          setConnection("closed");
        }
        return;
      }
      setConnection("error");
      setError(failure);
      if (!isRefused(failure)) {
        retryLater(open);
      }
    },
    [retryLater]
  );

  const connect = useCallback(async () => {
    if (!url) {
      return;
    }

    cleanup();

    const controller = new AbortController();
    abortRef.current = controller;

    setConnection(retryCountRef.current > 0 ? "reconnecting" : "connecting");

    let openedAt = Number.POSITIVE_INFINITY;
    let failure: StraitError | undefined;
    let sent: HeaderRecord | undefined;
    try {
      const { headers } = optionsRef.current ?? {};
      sent = typeof headers === "function" ? await headers() : headers;
      if (controller.signal.aborted) {
        return;
      }
      const body = await openStream(
        url,
        sent,
        controller.signal,
        optionsRef.current
      );
      if (controller.signal.aborted) {
        return;
      }
      setRetryCount(0);
      setError(null);
      if (body === undefined) {
        setConnection("closed");
        return;
      }
      openedAt = Date.now();
      setConnection("connected");

      await readEvents(body.getReader(), controller.signal, (raw) => {
        // Only a message sets the pause back: a server that closes at once would be asked all the time.
        retryCountRef.current = 0;
        const message = hearMessage<T>(
          raw,
          commitData,
          optionsRef.current?.onMessage
        );
        if (optionsRef.current?.isLast?.(message) === true) {
          controller.abort();
          setConnection("closed");
        }
      });
    } catch (err) {
      failure = streamError(err, sent);
    }

    if (controller.signal.aborted) {
      return;
    }
    if (Date.now() - openedAt >= maxRetryDelay) {
      // A quiet stream that a proxy cuts now and then is healthy.
      retryCountRef.current = 0;
    }
    endStream(failure, connect);
  }, [url, maxRetryDelay, endStream, cleanup, commitData]);

  const close = useCallback(() => {
    cleanup();
    setConnection("closed");
  }, [cleanup]);

  const reconnect = useCallback(() => {
    retryCountRef.current = 0;
    setRetryCount(0);
    setError(null);
    connect();
  }, [connect]);

  useEffect(() => {
    // Another address is another stream: what was wrong with the last one is not wrong with it.
    retryCountRef.current = 0;
    setRetryCount(0);
    setError(null);
    if (url === null) {
      setConnection("idle");
    }
    connect();
    return () => {
      cleanup();
    };
  }, [url, connect, cleanup]);

  return {
    data,
    connection,
    error,
    retryCount,
    close,
    reconnect,
  };
};
