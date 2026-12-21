/**
 * Reads a server-sent event stream of the Strait API, such as `GET /v2/runs/{run_id}/stream`.
 *
 * @module
 */
import { Effect, Option, Redacted, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { StraitError } from "./errors";
import { straitError } from "./errors";
import type { ClientSettings } from "./http";
import * as Ids from "./id-schemas";

/**
 * One message of the stream of a run: a change of its status, with the run's attempt, error and result when it ended.
 *
 * @example
 * ```ts
 * import type { RunStreamMessage } from "@strait/ts";
 *
 * const ended = (message: RunStreamMessage) => message.status === "completed";
 * ```
 */
export interface RunStreamMessage {
  /** The attempt of the run. */
  readonly attempt?: number | undefined;
  /** The error of the run, when it failed. */
  readonly error?: string | undefined;
  /** The public id of the event (`evt_...`). */
  readonly event_id?: string | undefined;
  /** The result of the run, when it completed. */
  readonly result?: unknown;
  /** The run the message is about. */
  readonly run_id?: Ids.RunIdType | undefined;
  /** The order of the message among those of the run. */
  readonly seq?: number | undefined;
  /** The status of the run now. */
  readonly status?: string | undefined;
  /** When the change happened. */
  readonly timestamp?: string | undefined;
  /** The kind of message, such as `run.completed`. */
  readonly type: string;
}

const LEADING_SPACE = /^ /u;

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

interface Frame {
  readonly data: readonly string[];
  readonly event: string | undefined;
}

/** Splits text lines into the `data` of each event, as the SSE format says: a blank line ends an event. */
export const sseEvents = <E, R>(
  lines: Stream.Stream<string, E, R>
): Stream.Stream<
  { readonly event: string | undefined; readonly data: string },
  E,
  R
> =>
  lines.pipe(
    Stream.mapAccum(
      (): Frame => ({ data: [], event: undefined }),
      (
        frame,
        line
      ): readonly [
        Frame,
        ReadonlyArray<{
          readonly event: string | undefined;
          readonly data: string;
        }>,
      ] => {
        if (line === "") {
          return frame.data.length === 0
            ? [{ data: [], event: undefined }, []]
            : [
                { data: [], event: undefined },
                [{ event: frame.event, data: frame.data.join("\n") }],
              ];
        }
        if (line.startsWith(":")) {
          return [frame, []];
        }
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const value =
          colon < 0 ? "" : line.slice(colon + 1).replace(LEADING_SPACE, "");
        if (field === "data") {
          return [{ ...frame, data: [...frame.data, value] }, []];
        }
        if (field === "event") {
          return [{ ...frame, event: value }, []];
        }
        return [frame, []];
      }
    )
  );

/**
 * Opens the stream of a run once and gives its messages until the server closes it. A run that has ended answers
 * `410`, which fails with code `gone`.
 */
export const openRunStream = (
  settings: ClientSettings,
  runId: Ids.RunIdType
): Stream.Stream<RunStreamMessage, StraitError, HttpClient.HttpClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const request = HttpClientRequest.get(
        `${settings.baseUrl}/v2/runs/${encodeURIComponent(runId)}/stream`
      ).pipe(
        HttpClientRequest.setHeaders(settings.headers),
        HttpClientRequest.setHeader("Accept", "text/event-stream"),
        HttpClientRequest.bearerToken(Redacted.value(settings.token))
      );
      const response = yield* http
        .execute(request)
        .pipe(
          Effect.mapError((error) =>
            straitError(
              "strait.transport",
              `The stream of run ${runId} could not be opened: ${error.reason._tag}`
            )
          )
        );
      if (response.status === 410) {
        return yield* straitError("gone", `Run ${runId} has ended`, {
          status: 410,
        });
      }
      if (response.status < 200 || response.status >= 300) {
        return yield* straitError(
          "strait.http_status",
          `The stream of run ${runId} answered ${response.status}`,
          { status: response.status }
        );
      }
      return response.stream.pipe(
        Stream.mapError(() =>
          straitError("strait.transport", `The stream of run ${runId} broke`)
        ),
        Stream.decodeText(),
        Stream.splitLines,
        sseEvents,
        Stream.filter((event) => event.event !== "error"),
        Stream.map((event) => decodeMessage(event.data)),
        Stream.filter(Option.isSome),
        Stream.map((message) => message.value)
      );
    })
  );
