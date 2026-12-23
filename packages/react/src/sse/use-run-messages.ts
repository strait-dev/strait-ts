import type { RunId, RunStreamMessage, StraitError } from "@strait/ts";
import { useEffect, useState } from "react";

import { useStraitClient } from "../context";
import { asStraitError } from "../errors";
import type { SSEConnectionState } from "./use-sse";

/** What {@link useRunMessages} holds. */
export type RunMessagesState = {
  /** The last message of the run's stream, or `null` before the first. */
  readonly latest: RunStreamMessage | null;
  /**
   * `connected` while the run is followed, also while the client connects again by itself; `closed` once the run has
   * ended.
   */
  readonly connection: SSEConnectionState;
  /** The error that closed the stream, if any. */
  readonly error: StraitError | null;
};

const IDLE: RunMessagesState = {
  latest: null,
  connection: "idle",
  error: null,
};

/**
 * Follows a run through `client.subscribe` of `@strait/ts`: the messages of `GET /v2/runs/{run_id}/stream`, opened
 * again when the server closes it, until the run has ended. The client sends its own key, so no stream settings
 * are needed. `null` follows nothing. Internal: the run hooks build on it.
 */
export const useRunMessages = (
  runId: string | null,
  onMessage?: (message: RunStreamMessage) => void
): RunMessagesState => {
  const client = useStraitClient();
  const [state, setState] = useState<RunMessagesState>(IDLE);

  useEffect(() => {
    if (runId === null) {
      setState(IDLE);
      return;
    }
    let stopped = false;
    const iterator = client.subscribe(runId as RunId)[Symbol.asyncIterator]();
    setState({ latest: null, connection: "connected", error: null });
    const pump = async () => {
      try {
        // The iterator itself, so the cleanup can let it go.
        for await (const message of {
          [Symbol.asyncIterator]: () => iterator,
        }) {
          if (stopped) {
            break;
          }
          onMessage?.(message);
          setState((previous) => ({ ...previous, latest: message }));
        }
      } catch (error) {
        if (!stopped) {
          setState((previous) => ({
            ...previous,
            connection: "error",
            error: asStraitError(error),
          }));
        }
      } finally {
        if (!stopped) {
          setState((previous) =>
            previous.connection === "error"
              ? previous
              : { ...previous, connection: "closed" }
          );
        }
      }
    };
    void pump();
    return () => {
      stopped = true;
      void iterator.return?.();
    };
    // onMessage is read on each message; a new function does not open the stream again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, runId]);

  return state;
};
