/**
 * Reads a server-sent event stream of the Strait API, such as `GET /v2/runs/{run_id}/stream`.
 *
 * @module
 */
import { Duration, Effect, Option, Schema, Stream } from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";
import { straitError } from "./errors";
import type { ClientSettings } from "./http";
import { causeOf, hostOf, retryAfterMs, withAccess } from "./http";
import * as Ids from "./id-schemas";
import { networkReason } from "./network-error";
import { pathProblem } from "./path-value";
import type { SseEvent } from "./sse-parser";
import { makeSseParser } from "./sse-parser";
import type { RunStreamMessage } from "./types";

/** A message as the server sends it. A `status_change` names the new status in `to`; it carries no result. */
const Message = Schema.Struct({
  type: Schema.String,
  runId: Schema.optional(Ids.RunId),
  to: Schema.optional(Schema.String),
  seq: Schema.optional(Schema.Int),
  eventId: Schema.optional(Schema.String),
  attempt: Schema.optional(Schema.Int),
  error: Schema.optional(Schema.String),
  timestamp: Schema.optional(Schema.String),
  // The names on the wire.
}).pipe(Schema.encodeKeys({ runId: "run_id", eventId: "event_id" }));
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Message)
);

/** The type of the message that says the run has a new status. */
export const STATUS_CHANGE = "status_change";

const messageOf = ({
  to,
  ...message
}: typeof Message.Type): RunStreamMessage =>
  message.type === STATUS_CHANGE && to !== undefined
    ? { ...message, status: to }
    : message;

/** Reads text as server-sent events. */
export const sseEvents = <E, R>(
  text: Stream.Stream<string, E, R>
): Stream.Stream<SseEvent, E, R> =>
  Stream.suspend(() => {
    const parse = makeSseParser();
    return Stream.flattenIterable(Stream.map(text, parse));
  });

/**
 * Opens one of the event streams of a run once. The events it gives end when the server closes the stream, and fail
 * with `strait.transport` when the connection drops. A run that has ended answers `410`, which fails with code `gone`.
 * The connection is held by the scope.
 */
export const openRunEvents = Effect.fn("strait.openRunEvents")(function* (
  settings: ClientSettings,
  runId: Ids.RunIdType,
  name: "chunk-stream" | "stream"
) {
  const problem = pathProblem(runId);
  if (problem !== undefined) {
    return yield* straitError(
      "strait.invalid_input",
      `${name === "stream" ? "stream-run" : "stream-run-chunks"} needs path.run_id, which ${problem}`,
      { field: "path.run_id" }
    );
  }
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const host = hostOf(settings.apiUrl);
  const request = HttpClientRequest.get(
    `${settings.apiUrl}/v2/runs/${encodeURIComponent(runId)}/${name}`
  ).pipe(
    withAccess(settings),
    HttpClientRequest.setHeader("Accept", "text/event-stream")
  );
  const response = yield* http.execute(request).pipe(
    Effect.mapError((error) =>
      straitError(
        "strait.transport",
        `The stream of run ${runId} could not be opened at ${host}: ${networkReason(error.reason.cause)}`,
        { cause: causeOf(settings, error) }
      )
    ),
    Effect.timeoutOrElse({
      duration: Duration.millis(settings.timeoutMs),
      orElse: () =>
        Effect.fail(
          straitError(
            "strait.timeout",
            `The stream of run ${runId} was not opened within ${settings.timeoutMs} ms by ${host}`
          )
        ),
    })
  );
  if (response.status === 410) {
    return yield* straitError("gone", `Run ${runId} has ended`, {
      status: 410,
    });
  }
  if (response.status < 200 || response.status >= 300) {
    const retryAfter = yield* retryAfterMs(
      Option.getOrUndefined(Headers.get(response.headers, "retry-after"))
    );
    return yield* straitError(
      "strait.http_status",
      `The stream of run ${runId} answered ${response.status}`,
      {
        status: response.status,
        retryAfterMs: Option.getOrUndefined(retryAfter),
      }
    );
  }
  return response.stream.pipe(
    Stream.mapError((error) =>
      straitError(
        "strait.transport",
        `The stream of run ${runId} from ${host} broke: ${networkReason(error.reason.cause)}`,
        { cause: causeOf(settings, error) }
      )
    ),
    Stream.decodeText(),
    sseEvents,
    Stream.filter((event) => event.event !== "error")
  );
});

/** Opens the messages of a run once: the events of {@link openRunEvents} that can be read. */
export const openRunStream = Effect.fn("strait.openRunStream")(function* (
  settings: ClientSettings,
  runId: Ids.RunIdType
) {
  const events = yield* openRunEvents(settings, runId, "stream");
  return events.pipe(
    Stream.map((event) => decodeMessage(event.data)),
    Stream.filter(Option.isSome),
    Stream.map((message) => messageOf(message.value))
  );
});
