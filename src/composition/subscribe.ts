/**
 * Following a run as it goes: the messages of its stream, opened again when the server closes it, until the run
 * has ended.
 *
 * @module
 */
import { Effect, Stream } from "effect";
import type { HttpClient } from "effect/http";
import type { Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import type { ClientSettings } from "../client/http";
import type { RunId } from "../client/ids";
import { openRunStream } from "../client/sse";
import { isRunEnded } from "../client/status";
import type { RunStreamMessage } from "../client/types";

/**
 * Gives the messages of a run's stream until the run has ended. The server sends no message twice and replays none
 * after a reconnect, so when the stream closes before the run ended, the run is read again: an ended run ends the
 * stream, else it is opened again.
 */
export const subscribeEffect = (
  settings: ClientSettings,
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError>,
  runId: RunId
): Stream.Stream<RunStreamMessage, StraitError, HttpClient.HttpClient> => {
  const follow = (): Stream.Stream<
    RunStreamMessage,
    StraitError,
    HttpClient.HttpClient
  > =>
    openRunStream(settings, runId).pipe(
      Stream.catchTag("StraitError", (error) =>
        error.code === "gone" ? Stream.empty : Stream.fail(error)
      ),
      Stream.concat(
        Stream.unwrap(
          getRun({ path: { run_id: runId } }).pipe(
            Effect.map((run) =>
              isRunEnded(run.status) ? Stream.empty : Stream.suspend(follow)
            )
          )
        )
      )
    );
  return follow();
};
