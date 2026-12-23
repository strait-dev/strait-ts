import { useCallback, useEffect, useRef, useState } from "react";

/** The chunks of one text stream so far. */
export type Chunks = {
  readonly add: (event: {
    readonly chunk?: string;
    readonly done?: boolean;
  }) => void;
  readonly chunks: readonly string[];
  readonly isDone: boolean;
  readonly text: string;
};

/**
 * Collects the chunks of a stream, and starts again when `key` changes. The chunks are appended to one array in a ref,
 * which avoids an O(n^2) copy on every token; a counter renders whenever one comes.
 */
export const useChunks = (key: string | null): Chunks => {
  const chunksRef = useRef<string[]>([]);
  const textRef = useRef("");
  const [, setVersion] = useState(0);
  const [isDone, setIsDone] = useState(false);

  useEffect(() => {
    chunksRef.current = [];
    textRef.current = "";
    setIsDone(false);
    setVersion((version) => version + 1);
  }, [key]);

  const add = useCallback<Chunks["add"]>(({ chunk, done }) => {
    if (chunk) {
      textRef.current += chunk;
      chunksRef.current.push(chunk);
      setVersion((version) => version + 1);
    }
    if (done === true) {
      setIsDone(true);
    }
  }, []);

  return { add, text: textRef.current, chunks: chunksRef.current, isDone };
};
