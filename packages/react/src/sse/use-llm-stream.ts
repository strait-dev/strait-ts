import { useState } from "react";

import { useStraitClient } from "../context";
import { useSSE } from "./use-sse";

/**
 * Result from {@link useLLMStream}.
 */
export type UseLLMStreamResult = {
  readonly text: string;
  readonly chunks: readonly string[];
  readonly isDone: boolean;
  readonly tokenCount: number;
  readonly isConnected: boolean;
  readonly error: unknown;
};

/**
 * Subscribes to LLM text streaming chunks for a run via SSE.
 *
 * Accumulates text chunks into a complete string as they arrive.
 *
 * @param runId - The run identifier to stream from.
 * @returns Accumulated text, individual chunks, completion status, and token count.
 *
 * @example
 * ```tsx
 * function LLMOutput({ runId }: { runId: string }) {
 *   const { text, isDone, tokenCount } = useLLMStream(runId);
 *   return (
 *     <div>
 *       <pre>{text}{!isDone && "..."}</pre>
 *       <small>{tokenCount} tokens</small>
 *     </div>
 *   );
 * }
 * ```
 */
export const useLLMStream = (runId: string): UseLLMStreamResult => {
  const client = useStraitClient();
  const { baseUrl, authToken } = client.config;

  const [chunks, setChunks] = useState<string[]>([]);
  const [isDone, setIsDone] = useState(false);
  const [tokenCount, setTokenCount] = useState(0);

  const sseUrl = baseUrl
    ? `${baseUrl}/v1/runs/${runId}/stream/chunks?token=${encodeURIComponent(authToken)}`
    : null;

  const sse = useSSE<{ chunk?: string; done?: boolean; token_count?: number }>(
    sseUrl,
  );

  if (sse.data) {
    if (sse.data.chunk) {
      setChunks((prev) => [...prev, sse.data!.chunk!]);
    }
    if (sse.data.done) {
      setIsDone(true);
    }
    if (sse.data.token_count !== undefined) {
      setTokenCount(sse.data.token_count);
    }
  }

  return {
    text: chunks.join(""),
    chunks,
    isDone,
    tokenCount,
    isConnected: sse.isConnected,
    error: sse.error,
  };
};
