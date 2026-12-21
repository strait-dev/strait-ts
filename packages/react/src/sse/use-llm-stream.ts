import { useCallback, useEffect, useRef, useState } from "react";

import { streamUrl, useStraitStreams } from "../context";
import { useSSE } from "./use-sse";

/**
 * Result from {@link useLLMStream}.
 */
export type UseLLMStreamResult = {
  /** The chunks so far, joined. */
  readonly text: string;
  /** Each chunk as it came. */
  readonly chunks: readonly string[];
  /** Whether the stream sent its last chunk (`done`). */
  readonly isDone: boolean;
  readonly isConnected: boolean;
  readonly error: unknown;
};

/** Options for {@link useLLMStream}. */
export type UseLLMStreamOptions = {
  /** Only the chunks of this stream of the run. Default: `"default"`, the stream a job writes to without a name. */
  readonly streamId?: string;
};

/** One event of `GET /v2/runs/{run_id}/chunk-stream`. */
type ChunkEvent = {
  readonly type?: string;
  readonly chunk?: string;
  readonly stream_id?: string;
  readonly done?: boolean;
};

/**
 * Streams the text chunks a run publishes, such as the tokens of a model, from
 * `GET /v2/runs/{run_id}/chunk-stream`. Chunks are not stored or replayed: the hook shows those sent while it is
 * open. It needs the `streams` setting of {@link StraitProvider}; without it, it stays idle.
 *
 * @param runId - The run id (`run_...`).
 * @param options - Which stream of the run to show.
 * @returns The text so far, each chunk, and whether the stream is done.
 *
 * @example
 * ```tsx
 * function Answer({ runId }: { runId: string }) {
 *   const { text, isDone } = useLLMStream(runId);
 *   return <pre>{text}{isDone ? "" : "..."}</pre>;
 * }
 * ```
 */
export const useLLMStream = (
  runId: string,
  options?: UseLLMStreamOptions
): UseLLMStreamResult => {
  const streams = useStraitStreams();
  const streamId = options?.streamId ?? "default";

  // Chunks are appended to a stable array in a ref to avoid an O(n^2) copy on every token. A version counter forces
  // a render whenever chunks are pushed.
  const chunksRef = useRef<string[]>([]);
  const textRef = useRef("");
  const [, setVersion] = useState(0);
  const [isDone, setIsDone] = useState(false);

  useEffect(() => {
    chunksRef.current = [];
    textRef.current = "";
    setIsDone(false);
    setVersion((version) => version + 1);
  }, [runId, streamId]);

  const handleMessage = useCallback(
    (data: unknown) => {
      const event = data as ChunkEvent;
      if ((event.stream_id ?? "default") !== streamId) {
        return;
      }
      if (event.chunk) {
        textRef.current += event.chunk;
        chunksRef.current.push(event.chunk);
        setVersion((version) => version + 1);
      }
      if (event.done === true) {
        setIsDone(true);
      }
    },
    [streamId]
  );

  const sse = useSSE<ChunkEvent>(
    streamUrl(streams, `/v2/runs/${encodeURIComponent(runId)}/chunk-stream`),
    {
      transport: "fetch",
      headers: streams?.headers,
      onMessage: handleMessage,
    }
  );

  return {
    text: textRef.current,
    chunks: chunksRef.current,
    isDone,
    isConnected: sse.isConnected,
    error: sse.error,
  };
};
