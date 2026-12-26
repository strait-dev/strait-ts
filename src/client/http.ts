/**
 * One call of an operation of the REST API: encode the input with the operation's schemas, send it with the
 * `HttpClient` of the context, retry what is safe to retry, and decode the answer or turn it into a
 * {@link StraitError}.
 *
 * Retries: a `429` is always retried, since the server did not act on it. A `500`, `502`, `503` or `504` and a failure
 * of the network are retried when the call is safe to send again: a read, or a write with an idempotency key.
 * A `409` that says the first request with the key is still being processed is waited for longer, as its answer comes.
 * A bulk trigger is safe when each of its items has a key. An operation that takes an idempotency key gets one when the caller gives none, and every retry sends the same key.
 * The wait is the server's `Retry-After` when it sends one, else an exponential backoff with full jitter. Retries stop
 * after `retry.maxRetries`, and a `Retry-After` longer than `retry.maxDelay` is not waited for.
 *
 * @module
 */
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Option,
  Random,
  Redacted,
  Schema,
} from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import type { HttpClientError, HttpClientResponse } from "effect/http";
import { Headers, HttpClient, HttpClientRequest } from "effect/http";
import { withDigest } from "../register/digest";
import type { operations } from "./_generated/operations";
import type { Operations } from "./_generated/types";
import type { StraitError } from "./errors";
import { straitError } from "./errors";
import { blankKey } from "./idempotency-key";
import { causeWithout, networkReason } from "./network-error";
import { pathProblem } from "./path-value";

/** One entry of the operation table. */
export type Operation = (typeof operations)[keyof typeof operations];

/** The settings of a client, after its options were checked. */
export interface ClientSettings {
  readonly apiUrl: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly maxDelayMs: number;
  /** How often a call is sent again after its first request. */
  readonly maxRetries: number;
  readonly timeoutMs: number;
  /** The API key. `undefined` in a browser, where the route of the user's server adds it. */
  readonly token: Redacted.Redacted<string> | undefined;
}

/** The parts of a call's input, as the operation table names them. */
export interface CallInput {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, unknown>> | undefined;
  readonly path?: Readonly<Record<string, unknown>> | undefined;
  readonly query?: Readonly<Record<string, unknown>> | undefined;
}

const ErrorBody = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    field: Schema.optional(Schema.String),
    details: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
  request_id: Schema.optional(Schema.String),
});
const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(ErrorBody)
);

/** Whether each item of a bulk trigger has an idempotency key, so a second request starts no second run. */
const isKeyedBulkTrigger = (operation: Operation, body: unknown): boolean => {
  if (operation.id !== "bulk-trigger-job") {
    return false;
  }
  const { items } = body as Operations["bulk-trigger-job"]["input"]["body"];
  return items?.every((item) => Boolean(item.idempotency_key)) === true;
};

const READS = new Set(["GET", "HEAD"]);
/** The statuses of a server that failed or is away for now. Whether it did the work, nobody knows. */
const FAILED_FOR_NOW: ReadonlySet<number | undefined> = new Set([
  500, 502, 503, 504,
]);
const BASE_DELAY_MS = 250;
/** The first wait for a request with the same key that is still at work, which is likely to need seconds. */
const BUSY_KEY_DELAY_MS = 1000;
const BUSY_KEY = /idempotency key is currently being processed/iu;

/** Whether the server still works on an earlier request with this key. Its answer is given to a later one. */
const isKeyBusy = ({ message, status }: StraitError): boolean =>
  status === 409 && BUSY_KEY.test(message);

const invalidInput = (
  operation: Operation,
  part: string,
  error: Schema.SchemaError
): StraitError =>
  straitError(
    "strait.invalid_input",
    `The ${part} of ${operation.id} does not match its schema: ${error.message}`,
    { field: part }
  );

const encodePart = Effect.fn("encodePart")(function* (
  operation: Operation,
  part: "path" | "query" | "headers",
  schema: Schema.Top | undefined,
  value: unknown
) {
  if (schema === undefined || value === undefined) {
    return {} as Readonly<Record<string, unknown>>;
  }
  const encoded = yield* Schema.encodeUnknownEffect(
    schema as Schema.Codec<unknown, unknown>
  )(value).pipe(
    Effect.mapError((error) => invalidInput(operation, part, error))
  );
  return encoded as Readonly<Record<string, unknown>>;
});

/** The texts of a query parameter. A list is sent once for each value: the server does not split one text at commas. */
const queryValues = (value: unknown): readonly string[] =>
  value === undefined || value === null ? [] : [value].flat().map(String);

const buildUrl = (
  settings: ClientSettings,
  operation: Operation,
  path: Readonly<Record<string, unknown>>,
  query: Readonly<Record<string, unknown>>
): Effect.Effect<URL, StraitError> => {
  let wrong: { readonly name: string; readonly problem: string } | undefined;
  const pathname = operation.path.replace(
    /\{(?<name>[^}]+)\}/gu,
    (_, name: string) => {
      const value = path[name];
      if (value === undefined || value === null) {
        wrong ??= { name, problem: "is missing" };
        return "";
      }
      const problem = pathProblem(String(value));
      if (problem !== undefined) {
        wrong ??= { name, problem };
        return "";
      }
      return encodeURIComponent(String(value));
    }
  );
  if (wrong !== undefined) {
    return Effect.fail(
      straitError(
        "strait.invalid_input",
        `${operation.id} needs path.${wrong.name}, which ${wrong.problem}`,
        { field: `path.${wrong.name}` }
      )
    );
  }
  const url = new URL(`${settings.apiUrl}${pathname}`);
  for (const [key, value] of Object.entries(query)) {
    for (const text of queryValues(value)) {
      url.searchParams.append(key, text);
    }
  }
  return Effect.succeed(url);
};

const encodeBody = Effect.fn("encodeBody")(function* (
  operation: Operation,
  body: unknown
) {
  if (operation.body === undefined || body === undefined) {
    return;
  }
  if (operation.bodyKind === "bytes") {
    return body instanceof Uint8Array
      ? body
      : yield* straitError(
          "strait.invalid_input",
          `The body of ${operation.id} must be a Uint8Array`,
          { field: "body" }
        );
  }
  return yield* Schema.encodeUnknownEffect(
    Schema.fromJsonString(operation.body as Schema.Codec<unknown, unknown>)
  )(body).pipe(
    Effect.mapError((error) => invalidInput(operation, "body", error))
  );
});

/** Adds the headers of the client to a request, and its API key when it has one. */
export const withAccess =
  (settings: ClientSettings) =>
  (request: HttpClientRequest.HttpClientRequest) => {
    const own = HttpClientRequest.setHeaders(request, settings.headers);
    return settings.token === undefined
      ? own
      : HttpClientRequest.bearerToken(own, Redacted.value(settings.token));
  };

/** What made a request fail, without the API key and the headers of the client. */
export const causeOf = (
  settings: ClientSettings,
  error: HttpClientError.HttpClientError
): unknown =>
  causeWithout(error.reason.cause, [
    ...(settings.token === undefined ? [] : [Redacted.value(settings.token)]),
    ...Object.values(settings.headers),
  ]);

/** The host of a URL, for a message: never its query. */
export const hostOf = (url: string): string =>
  URL.canParse(url) ? new URL(url).host : "the server";

/** The wait a `Retry-After` header asks for, in milliseconds. */
export const retryAfterMs = Effect.fn("retryAfterMs")(function* (
  header: string | undefined
) {
  if (header === undefined || header.trim() === "") {
    return Option.none<number>();
  }
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Option.some(Math.ceil(seconds * 1000));
  }
  const date = DateTime.make(header);
  if (Option.isNone(date)) {
    return Option.none<number>();
  }
  const now = yield* Clock.currentTimeMillis;
  return Option.some(Math.max(0, DateTime.toEpochMillis(date.value) - now));
});

/** What went wrong, and how often the request was sent when that was more than once. */
const afterRetries = (what: string, retries: number): string =>
  retries === 0
    ? what
    : `${what}${what.endsWith(".") ? "" : "."} The SDK sent the request ${retries + 1} times`;

const errorFromResponse = Effect.fn("errorFromResponse")(function* (
  operation: Operation,
  response: HttpClientResponse.HttpClientResponse,
  retries: number
) {
  const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
  const retryAfter = yield* retryAfterMs(
    Option.getOrUndefined(Headers.get(response.headers, "retry-after"))
  );
  const retry = Option.getOrUndefined(retryAfter);
  const body = decodeErrorBody(text);
  if (Option.isSome(body)) {
    const { error, request_id } = body.value;
    return straitError(error.code, afterRetries(error.message, retries), {
      status: response.status,
      field: error.field,
      requestId: request_id,
      details: error.details ?? undefined,
      retryAfterMs: retry,
    });
  }
  return straitError(
    "strait.http_status",
    afterRetries(
      `${operation.id} answered ${response.status} without an error body`,
      retries
    ),
    { status: response.status, retryAfterMs: retry }
  );
});

/** The bytes of a stored value, checked with the hash the server sends for one that is in object storage. */
const readBytes = Effect.fn("readBytes")(function* (
  operation: Operation,
  response: HttpClientResponse.HttpClientResponse
) {
  const bytes = new Uint8Array(yield* response.arrayBuffer);
  const hash = Headers.get(response.headers, "strait-value-sha256");
  if (Option.isNone(hash)) {
    return bytes;
  }
  const digest = yield* Digest.Digest;
  const found = yield* digest.digestHex(Digest.sha256, bytes);
  return found === hash.value.toLowerCase()
    ? bytes
    : yield* straitError(
        "strait.transport",
        `The answer of ${operation.id} from ${hostOf(response.request.url)} is not what was stored: its SHA-256 is another one`,
        { status: response.status }
      );
}, withDigest);

/** The types of an export that is not JSON: its text is the answer, as it is. */
const EXPORT_TEXT = /^(?:text\/csv|application\/x-ndjson)(?:;|$)/iu;

const decodeResponse = Effect.fn("decodeResponse")(function* (
  settings: ClientSettings,
  operation: Operation,
  response: HttpClientResponse.HttpClientResponse,
  retries: number
) {
  const unread = (error: HttpClientError.HttpClientError) =>
    straitError(
      "strait.transport",
      afterRetries(
        `The answer of ${operation.id} from ${hostOf(response.request.url)} could not be read: ${networkReason(error.reason.cause)}`,
        retries
      ),
      { status: response.status, cause: causeOf(settings, error) }
    );
  if (operation.responseKind === "bytes") {
    return yield* readBytes(operation, response).pipe(
      Effect.catchTag("HttpClientError", (error) => Effect.fail(unread(error)))
    );
  }
  const text = yield* response.text.pipe(Effect.mapError(unread));
  if (operation.response === undefined) {
    return;
  }
  const schema = operation.response as Schema.Codec<unknown, unknown>;
  const type = Option.getOrElse(
    Headers.get(response.headers, "content-type"),
    () => ""
  );
  return yield* Schema.decodeUnknownEffect(
    EXPORT_TEXT.test(type) ? schema : Schema.fromJsonString(schema)
  )(text).pipe(
    Effect.mapError((error) =>
      straitError(
        "strait.decode",
        `The answer of ${operation.id} does not match the API contract: ${error.message}`,
        { status: response.status }
      )
    )
  );
});

const isRetryable = (error: StraitError, safe: boolean): boolean => {
  if (error.status === 429) {
    return true;
  }
  if (!safe) {
    return false;
  }
  return (
    FAILED_FOR_NOW.has(error.status) ||
    isKeyBusy(error) ||
    error.code === "strait.transport" ||
    error.code === "strait.timeout"
  );
};

const backoff = Effect.fn("backoff")(function* (
  settings: ClientSettings,
  retry: number,
  error: StraitError
) {
  if (error.retryAfterMs !== undefined) {
    return error.retryAfterMs <= settings.maxDelayMs
      ? Option.some(error.retryAfterMs)
      : Option.none<number>();
  }
  if (isKeyBusy(error)) {
    const longest = Math.min(
      settings.maxDelayMs,
      BUSY_KEY_DELAY_MS * 2 ** retry
    );
    return Option.some(
      Math.floor(yield* Random.nextBetween(longest / 2, longest))
    );
  }
  const cap = Math.min(settings.maxDelayMs, BASE_DELAY_MS * 2 ** retry);
  return Option.some(Math.floor(yield* Random.nextBetween(0, cap)));
});

/**
 * Calls one operation and decodes its answer. Fails with a {@link StraitError} only.
 */
export const call = Effect.fn("strait.call")(function* (
  settings: ClientSettings,
  operation: Operation,
  input: CallInput | undefined
) {
  // With a scope, an attempt that timed out lets its connection go, also while it reads the body.
  const http = HttpClient.withScope(yield* HttpClient.HttpClient);
  const path = yield* encodePart(
    operation,
    "path",
    operation.pathParams,
    input?.path
  );
  const query = yield* encodePart(
    operation,
    "query",
    operation.query,
    input?.query
  );
  const headers = yield* encodePart(
    operation,
    "headers",
    operation.headers,
    input?.headers
  );
  const blank = blankKey(headers, input?.body);
  if (blank !== undefined) {
    return yield* blank;
  }
  const url = yield* buildUrl(settings, operation, path, query);
  const body = yield* encodeBody(operation, input?.body);

  const keyHeader = operation.idempotencyHeader;
  let key: string | undefined;
  if (keyHeader !== undefined) {
    const given = headers[keyHeader] ?? headers["X-Idempotency-Key"];
    key =
      typeof given === "string"
        ? given
        : yield* (yield* SecureRandom.SecureRandom).uuidV4();
  }

  let request = HttpClientRequest.make(operation.method)(url, {
    acceptJson: true,
  }).pipe(withAccess(settings));
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      request = HttpClientRequest.setHeader(request, name, value);
    }
  }
  if (keyHeader !== undefined && key !== undefined) {
    request = HttpClientRequest.setHeader(request, keyHeader, key);
  }
  if (typeof body === "string") {
    request = HttpClientRequest.bodyText(request, body, "application/json");
  } else if (body instanceof Uint8Array) {
    request = HttpClientRequest.bodyUint8Array(
      request,
      body,
      "application/octet-stream"
    );
  }

  const safe =
    READS.has(operation.method) ||
    key !== undefined ||
    isKeyedBulkTrigger(operation, input?.body);
  const once = (retries: number) =>
    http.execute(request).pipe(
      Effect.mapError((error) =>
        straitError(
          "strait.transport",
          afterRetries(
            `${operation.method} ${url.origin}${url.pathname} failed: ${networkReason(error.reason.cause)}`,
            retries
          ),
          { cause: causeOf(settings, error) }
        )
      ),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? decodeResponse(settings, operation, response, retries)
          : Effect.flatMap(
              errorFromResponse(operation, response, retries),
              Effect.fail
            )
      ),
      Effect.scoped,
      // The headers and the body: a body that stalls is no answer.
      Effect.timeoutOrElse({
        duration: Duration.millis(settings.timeoutMs),
        orElse: () =>
          Effect.fail(
            straitError(
              "strait.timeout",
              afterRetries(
                `${operation.id} got no answer within ${settings.timeoutMs} ms from ${url.host}`,
                retries
              )
            )
          ),
      })
    );

  const attempt = (retry: number): Effect.Effect<unknown, StraitError> =>
    once(retry).pipe(
      Effect.catchTag("StraitError", (error) => {
        if (retry >= settings.maxRetries || !isRetryable(error, safe)) {
          return Effect.fail(error);
        }
        return backoff(settings, retry, error).pipe(
          Effect.flatMap((delay) =>
            Option.isNone(delay)
              ? Effect.fail(error)
              : Effect.logDebug("strait: retrying", {
                  operation: operation.id,
                  status: error.status,
                  retry: retry + 1,
                  delayMs: delay.value,
                }).pipe(
                  Effect.andThen(Effect.sleep(Duration.millis(delay.value))),
                  Effect.andThen(attempt(retry + 1))
                )
          )
        );
      })
    );

  return yield* attempt(0);
});
