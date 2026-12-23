import type { StraitError } from "@strait/ts";
import { useCallback } from "react";

import { useRunStream } from "../context";
import { useChunks } from "./use-chunks";
import type { SSEConnectionState } from "./use-sse";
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
  readonly connection: SSEConnectionState;
  readonly error: StraitError | null;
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
 * open. It needs the `streams` setting of {@link StraitProvider}; without it, it stays idle. In the pages of your
 * users take the hook of the same name of {@link createHooks}.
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
  const stream = useRunStream(runId, "chunk-stream");
  const streamId = options?.streamId ?? "default";
  const { add, chunks, isDone, text } = useChunks(`${runId} ${streamId}`);

  const handleMessage = useCallback(
    (data: unknown) => {
      const event = data as ChunkEvent;
      if ((event.stream_id ?? "default") === streamId) {
        add(event);
      }
    },
    [add, streamId]
  );

  const sse = useSSE<ChunkEvent>(stream.url, {
    transport: "fetch",
    headers: stream.headers,
    onMessage: handleMessage,
  });

  return {
    text,
    chunks,
    isDone,
    connection: stream.error === null ? sse.connection : "error",
    error: stream.error ?? sse.error,
  };
};
