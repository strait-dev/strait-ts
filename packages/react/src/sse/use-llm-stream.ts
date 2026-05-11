import { useCallback, useRef, useState } from "react";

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

type LLMChunkEvent = {
  readonly chunk?: string;
  readonly done?: boolean;
  readonly token_count?: number;
};

/**
 * Subscribes to LLM text streaming chunks for a run via SSE.
 *
 * Accumulates text chunks into a complete string as they arrive.
 * Uses a callback ref pattern to avoid setting state during render.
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
  const { baseUrl } = client.config;
  const authHeaders = client.getAuthHeaders();

  const [chunks, setChunks] = useState<string[]>([]);
  const [isDone, setIsDone] = useState(false);
  const [tokenCount, setTokenCount] = useState(0);
  const textRef = useRef("");

  const handleMessage = useCallback((data: unknown) => {
    const event = data as LLMChunkEvent;
    if (event.chunk) {
      textRef.current += event.chunk;
      setChunks((prev) => [...prev, event.chunk!]);
    }
    if (event.done) {
      setIsDone(true);
    }
    if (event.token_count !== undefined) {
      setTokenCount(event.token_count);
    }
  }, []);

  const sseUrl = baseUrl
    ? `${baseUrl}/v1/runs/${runId}/stream/chunks`
    : null;

  const sse = useSSE<LLMChunkEvent>(sseUrl, {
    transport: "fetch",
    headers:
      Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
    onMessage: handleMessage,
  });

  return {
    text: textRef.current,
    chunks,
    isDone,
    tokenCount,
    isConnected: sse.isConnected,
    error: sse.error,
  };
};
