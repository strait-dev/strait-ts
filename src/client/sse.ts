/**
 * Reads a server-sent event stream of the Strait API, such as `GET /v2/runs/{run_id}/stream`.
 *
 * @module
 */
import { Duration, Effect, Option, Redacted, Schema, Stream } from "effect";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";
import { straitError } from "./errors";
import type { ClientSettings } from "./http";
import { causeOf, hostOf, retryAfterMs } from "./http";
import * as Ids from "./id-schemas";
import { networkReason } from "./network-error";
import { pathProblem } from "./path-value";
import type { SseEvent } from "./sse-parser";
import { makeSseParser } from "./sse-parser";
import type { RunStreamMessage } from "./types";

const Message: Schema.Codec<RunStreamMessage, unknown> = Schema.Struct({
  type: Schema.String,
  run_id: Schema.optional(Ids.RunId),
  status: Schema.optional(Schema.String),
  seq: Schema.optional(Schema.Int),
  event_id: Schema.optional(Schema.String),
  attempt: Schema.optional(Schema.Int),
  error: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
  timestamp: Schema.optional(Schema.String),
});
const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Message)
);

/** Reads text as server-sent events. */
export const sseEvents = <E, R>(
  text: Stream.Stream<string, E, R>
): Stream.Stream<SseEvent, E, R> =>
  Stream.suspend(() => {
    const parse = makeSseParser();
    return Stream.flattenIterable(Stream.map(text, parse));
  });

/**
 * Opens the stream of a run once. The messages it gives end when the server closes the stream, and fail with
 * `strait.transport` when the connection drops. A run that has ended answers `410`, which fails with code `gone`. The
 * connection is held by the scope.
 */
export const openRunStream = Effect.fn("strait.openRunStream")(function* (
  settings: ClientSettings,
  runId: Ids.RunIdType
) {
  const problem = pathProblem(runId);
  if (problem !== undefined) {
    return yield* straitError(
      "strait.invalid_input",
      `stream-run needs path.run_id, which ${problem}`,
      { field: "path.run_id" }
    );
  }
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const host = hostOf(settings.baseUrl);
  const request = HttpClientRequest.get(
    `${settings.baseUrl}/v2/runs/${encodeURIComponent(runId)}/stream`
  ).pipe(
    HttpClientRequest.setHeaders(settings.headers),
    HttpClientRequest.setHeader("Accept", "text/event-stream"),
    HttpClientRequest.bearerToken(Redacted.value(settings.token))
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
    Stream.filter((event) => event.event !== "error"),
    Stream.map((event) => decodeMessage(event.data)),
    Stream.filter(Option.isSome),
    Stream.map((message) => message.value)
  );
});
