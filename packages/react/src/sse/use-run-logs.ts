import type { StraitError } from "@strait/ts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useRunStream } from "../context";
import type { SSEConnectionState } from "./use-sse";
import { useSSE } from "./use-sse";

/** One log line of a run. */
export type RunLogLine = {
  readonly level: string;
  readonly message: string;
  /** When the line was written, in milliseconds since the epoch. */
  readonly timestampMs: number | undefined;
};

/**
 * Result from {@link useRunLogs}.
 */
export type UseRunLogsResult = {
  /** The lines so far, oldest first. */
  readonly lines: readonly RunLogLine[];
  /** The stream of the lines. */
  readonly connection: SSEConnectionState;
  readonly error: StraitError | null;
};

/** One `log` event of `GET /v2/runs/{run_id}/log-stream`. */
type LogEvent = {
  readonly level?: string;
  readonly message?: string;
  readonly timestamp_unix_ms?: number;
};

/**
 * Streams the log lines a worker sends for a run, from `GET /v2/runs/{run_id}/log-stream`. Lines are not replayed:
 * the hook shows those sent while it is open. A run of a `serve()` handler sends none. It needs the `streams`
 * setting of {@link StraitProvider}; without it, it stays idle.
 *
 * @param runId - The run id (`run_...`).
 * @returns The log lines so far and the state of the stream.
 *
 * @example
 * ```tsx
 * function Logs({ runId }: { runId: string }) {
 *   const { lines } = useRunLogs(runId);
 *   return <ul>{lines.map((line, i) => <li key={i}>{line.level}: {line.message}</li>)}</ul>;
 * }
 * ```
 */
export const useRunLogs = (runId: string): UseRunLogsResult => {
  const stream = useRunStream(runId, "log-stream");
  const linesRef = useRef<RunLogLine[]>([]);
  const [, setVersion] = useState(0);

  useEffect(() => {
    linesRef.current = [];
    setVersion((version) => version + 1);
  }, [runId]);

  const handleMessage = useCallback((data: unknown) => {
    const event = data as LogEvent;
    if (event.message === undefined) {
      return;
    }
    linesRef.current.push({
      level: event.level ?? "info",
      message: event.message,
      timestampMs: event.timestamp_unix_ms,
    });
    setVersion((version) => version + 1);
  }, []);

  const sse = useSSE<LogEvent>(stream.url, {
    transport: "fetch",
    headers: stream.headers,
    onMessage: handleMessage,
  });

  return {
    lines: linesRef.current,
    connection: stream.error === null ? sse.connection : "error",
    error: stream.error ?? sse.error,
  };
};
