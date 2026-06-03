import { Duration, Effect, Metric, Schema } from "effect";
import { isParseError, TreeFormatter } from "effect/ParseResult";

import type { CircuitBreakerOpenError } from "../../composition/circuit-breaker";
import { buildRetrySchedule } from "../../composition/retry";
import { getAuthorizationHeader } from "../../config";
import {
  DecodeError,
  mapHttpError,
  RateLimitedError,
  type StraitSdkError,
  TransportError,
} from "../../errors";
import { StraitRuntimeTag } from "../../runtime";
import { loadOtel } from "../otel";
import { assertSafePath } from "../url/validate";
import type { HttpRequestOptions } from "./types";

/**
 * Internal sentinel used to thread a `Response` through `CircuitBreaker.execute`.
 *
 * The breaker records `failure` for any thrown error, so we need a way
 * to mark a 5xx response as "this counts as a breaker failure" while
 * still letting the caller read the response body and produce the
 * normal `mapHttpError` chain. We throw this from inside the breaker
 * and unwrap it on the other side.
 */
class HttpServerErrorSentinel extends Error {
  readonly response: Response;
  constructor(response: Response) {
    super(`server error: ${response.status}`);
    this.response = response;
  }
}

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const isRetryableMethod = (
  method: string,
  headers: Readonly<Record<string, string>>
): boolean => {
  if (IDEMPOTENT_METHODS.has(method.toUpperCase())) {
    return true;
  }
  // Callers may opt mutating requests into retries by sending an
  // explicit `Idempotency-Key` — the convention RFC 9110 names.
  return Object.keys(headers).some(
    (k) => k.toLowerCase() === "idempotency-key"
  );
};

const successStatusesDefault = [200, 201, 202, 204] as const;
const redactedHeaderValue = "<redacted>";

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-run-token",
  "x-strait-signature",
  "proxy-authorization",
]);

const httpRequestsTotal = Metric.counter("strait.http.requests.total");
const httpErrorsTotal = Metric.counter("strait.http.errors.total");

const redactHeaders = (
  headers: Readonly<Record<string, string>>
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      SENSITIVE_HEADER_NAMES.has(key.toLowerCase())
        ? redactedHeaderValue
        : value,
    ])
  );

const redactResponseHeaders = (response: Response): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of response.headers.entries()) {
    out[key] = SENSITIVE_HEADER_NAMES.has(key.toLowerCase())
      ? redactedHeaderValue
      : value;
  }
  return out;
};

const logDebugEvent = (
  enabled: boolean | undefined,
  payload: Record<string, unknown>
): Effect.Effect<void, never, never> =>
  enabled ? Effect.logDebug(payload) : Effect.void;

/**
 * Constructs a fully-qualified URL from a base URL, path, and optional
 * query parameters.
 *
 * `null` and `undefined` query values are silently omitted.
 */
const buildUrl = (
  baseUrl: string,
  path: string,
  query?: Readonly<Record<string, boolean | number | string | null | undefined>>
): string => {
  assertSafePath(path);
  const url = new URL(`${baseUrl}${path}`);

  if (!query) {
    return url.toString();
  }

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) {
      continue;
    }

    url.searchParams.set(key, String(value));
  }

  return url.toString();
};

/**
 * Decodes an unknown response body against an optional runtime schema.
 *
 * When no schema is provided the raw body is returned as-is (type-cast).
 */
const decodeResponse = <A>(
  schema: Schema.Schema<A> | undefined,
  body: unknown
): Effect.Effect<A, DecodeError> => {
  if (!schema) {
    return Effect.succeed(body as A);
  }

  return Effect.try({
    try: () => Schema.decodeUnknownSync(schema)(body),
    catch: (cause) => {
      const message = isParseError(cause)
        ? TreeFormatter.formatErrorSync(cause)
        : "response schema validation failed";
      return new DecodeError({ message, body, cause });
    },
  }).pipe(Effect.withSpan("HttpClient.decodeResponse"));
};

/**
 * Encodes a typed request body into its serialized form using the provided
 * schema.
 *
 * When no schema is provided the raw body is passed through unchanged.
 */
const decodeRequestBody = <A>(
  schema: Schema.Schema<A> | undefined,
  body: A
): Effect.Effect<unknown, DecodeError> => {
  if (!schema) {
    return Effect.succeed(body);
  }

  return Effect.try({
    try: () => Schema.encodeSync(schema)(body),
    catch: (cause) => {
      const message = isParseError(cause)
        ? TreeFormatter.formatErrorSync(cause)
        : "request schema encoding failed";
      return new DecodeError({ message, body, cause });
    },
  }).pipe(Effect.withSpan("HttpClient.decodeRequestBody"));
};

/** Attempts to parse a string as JSON, returning the raw string on failure. */
const tryParseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/**
 * Reads the body of a failed HTTP response, returning `undefined` when the
 * body cannot be read or parsed.
 */
const readErrorBody = (response: Response): Effect.Effect<unknown, never> =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: () => undefined as unknown,
  }).pipe(
    Effect.map((text) =>
      typeof text === "string" && text.length > 0
        ? tryParseJson(text)
        : undefined
    ),
    Effect.orElseSucceed(() => undefined),
    Effect.withSpan("HttpClient.readErrorBody")
  );

/**
 * Reads and parses the JSON body of a successful HTTP response.
 *
 * Returns `undefined` (cast to `A`) for empty bodies (e.g. 204 responses).
 */
const readSuccessBody = <A>(
  response: Response
): Effect.Effect<A, StraitSdkError> =>
  Effect.tryPromise({
    try: async () => {
      const text = await response.text();
      if (text.length === 0) {
        return undefined as A;
      }

      return JSON.parse(text) as A;
    },
    catch: (cause) =>
      new DecodeError({ message: "failed to decode JSON response", cause }),
  }).pipe(Effect.withSpan("HttpClient.readSuccessBody"));

/**
 * Extracts a human-readable error message from an API error body.
 *
 * Checks for `error` and `message` string fields before falling back to
 * the provided default.
 */
const extractErrorMessage = (errorBody: unknown, fallback: string): string => {
  if (typeof errorBody === "object" && errorBody !== null) {
    if (
      "error" in errorBody &&
      typeof (errorBody as Record<string, unknown>).error === "string"
    ) {
      return (errorBody as Record<string, string>).error;
    }
    if (
      "message" in errorBody &&
      typeof (errorBody as Record<string, unknown>).message === "string"
    ) {
      return (errorBody as Record<string, string>).message;
    }
  }

  return fallback || "request failed";
};

/**
 * Parses a `Retry-After` response header into milliseconds.
 *
 * Supports integer seconds and HTTP-date formats. Returns `undefined`
 * when the header is absent or unparseable.
 */
const parseRetryAfter = (header: string | null): number | undefined => {
  if (!header) {
    return;
  }

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }

  const date = Date.parse(header);
  if (!Number.isNaN(date)) {
    return Math.max(0, date - Date.now());
  }

  return;
};

/**
 * Executes an HTTP request against the Strait API.
 *
 * This is the lowest-level HTTP primitive in the SDK. It resolves the
 * runtime configuration from context, encodes the request body, issues
 * the fetch call, maps error responses, and decodes successful responses
 * against the provided schemas.
 *
 * When `autoRetry` is enabled in the client config, 429 responses are
 * automatically retried after the `Retry-After` delay (capped at
 * `maxRetryAfterMs`, default 60s) up to `maxRetries` times (default 3).
 *
 * The call is automatically wrapped in a trace span named
 * `"HttpClient.request"` for observability.
 */
export const request = <ReqBody = unknown, RespBody = unknown>(
  options: HttpRequestOptions<ReqBody, RespBody>
): Effect.Effect<RespBody, StraitSdkError, StraitRuntimeTag> =>
  Effect.gen(function* () {
    const runtime = yield* StraitRuntimeTag;

    const url = buildUrl(runtime.config.baseUrl, options.path, options.query);
    const timeoutMs = options.timeoutMs ?? runtime.config.timeoutMs ?? 30_000;

    yield* Effect.annotateCurrentSpan("http.method", options.method);
    yield* Effect.annotateCurrentSpan("http.path", options.path);
    yield* Effect.annotateCurrentSpan("http.timeout_ms", timeoutMs);

    const shouldValidate = runtime.config.validateSchemas !== false;

    let encodedBody: unknown;
    if (options.body === undefined) {
      encodedBody = undefined;
    } else if (shouldValidate) {
      encodedBody = yield* decodeRequestBody(
        options.requestSchema as Schema.Schema<ReqBody> | undefined,
        options.body
      );
    } else {
      encodedBody = options.body;
    }

    const headers: Record<string, string> = {
      Authorization: getAuthorizationHeader(runtime.config.auth),
      "Content-Type": "application/json",
      ...runtime.config.defaultHeaders,
      ...options.headers,
    };

    // Outbound W3C trace propagation: inject the active span context so the
    // server can link its spans to the caller's trace. Opt-out via
    // `tracePropagation: false`; no-op without OTel or an active span.
    if (runtime.config.tracePropagation !== false) {
      const otel = yield* Effect.promise(() => loadOtel());
      if (otel) {
        otel.propagation.inject(otel.context.active(), headers);
      }
    }

    yield* logDebugEvent(runtime.config.debug, {
      event: "request",
      method: options.method,
      url,
      headers: redactHeaders(headers),
      body: encodedBody,
      timeoutMs,
    });

    const doFetch = (): Promise<Response> =>
      runtime.fetch(url, {
        method: options.method,
        headers,
        body:
          encodedBody === undefined ? undefined : JSON.stringify(encodedBody),
        // Surface redirects as transport errors rather than silently
        // following them — cross-origin redirects strip the Authorization
        // header in some runtimes but not others, and a same-origin
        // redirect to an attacker-controlled path is itself a smell.
        redirect: "error",
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });

    const breaker = runtime.circuitBreaker;

    const response = yield* Effect.tryPromise({
      try: async () => {
        if (!breaker) {
          return doFetch();
        }
        try {
          return await breaker.execute(async () => {
            const r = await doFetch();
            if (r.status >= 500) {
              throw new HttpServerErrorSentinel(r);
            }
            return r;
          });
        } catch (e) {
          if (e instanceof HttpServerErrorSentinel) {
            return e.response;
          }
          throw e;
        }
      },
      catch: (cause) => {
        if (
          cause !== null &&
          typeof cause === "object" &&
          (cause as { _tag?: unknown })._tag === "CircuitBreakerOpenError"
        ) {
          return cause as CircuitBreakerOpenError;
        }
        return new TransportError({
          message: "request transport error",
          cause,
        });
      },
    });

    yield* Effect.annotateCurrentSpan("http.status", response.status);

    const taggedRequests = httpRequestsTotal.pipe(
      Metric.tagged("method", options.method),
      Metric.tagged("status", String(response.status))
    );
    yield* Metric.increment(taggedRequests);

    const successStatuses = options.successStatus ?? successStatusesDefault;

    if (!successStatuses.includes(response.status)) {
      const taggedErrors = httpErrorsTotal.pipe(
        Metric.tagged("method", options.method),
        Metric.tagged("status", String(response.status))
      );
      yield* Metric.increment(taggedErrors);
      const errorBody = yield* readErrorBody(response);
      yield* logDebugEvent(runtime.config.debug, {
        event: "response",
        method: options.method,
        url,
        status: response.status,
        headers: redactResponseHeaders(response),
        body: errorBody,
      });
      const statusMessage = extractErrorMessage(errorBody, response.statusText);

      if (response.status === 429) {
        const retryAfterMs = parseRetryAfter(
          response.headers.get("Retry-After")
        );
        return yield* Effect.fail(
          new RateLimitedError({
            status: 429,
            message: statusMessage,
            body: errorBody,
            retryAfterMs,
          })
        );
      }

      return yield* Effect.fail(
        mapHttpError(response.status, statusMessage, errorBody)
      );
    }

    const rawBody = yield* readSuccessBody<RespBody>(response);
    yield* logDebugEvent(runtime.config.debug, {
      event: "response",
      method: options.method,
      url,
      status: response.status,
      headers: redactResponseHeaders(response),
      body: rawBody,
    });
    // 204 No Content has no body -- skip schema validation
    if (response.status === 204 || !shouldValidate) {
      return rawBody;
    }
    return yield* decodeResponse(
      options.responseSchema as Schema.Schema<RespBody> | undefined,
      rawBody
    );
  }).pipe(
    Effect.withSpan("HttpClient.request", {
      attributes: { method: options.method, path: options.path },
    }),
    // Auto-retry for 429 rate-limited responses. The closure is created fresh
    // per request() call, so retryCount is scoped to each individual request.
    (baseEffect) => {
      let retryCount = 0;
      const withAutoRetry = (
        effect: Effect.Effect<RespBody, StraitSdkError, StraitRuntimeTag>
      ): Effect.Effect<RespBody, StraitSdkError, StraitRuntimeTag> =>
        Effect.catchTag(effect, "RateLimitedError", (err) =>
          Effect.gen(function* () {
            const runtime = yield* StraitRuntimeTag;
            const autoRetry = runtime.config.autoRetry;

            if (!autoRetry?.enabled) {
              return yield* Effect.fail(err as StraitSdkError);
            }

            const maxRetries = autoRetry.maxRetries ?? 3;
            const maxRetryAfterMs = autoRetry.maxRetryAfterMs ?? 60_000;

            if (retryCount >= maxRetries) {
              return yield* Effect.fail(err as StraitSdkError);
            }

            const delayMs = Math.min(err.retryAfterMs ?? 1000, maxRetryAfterMs);

            retryCount++;
            yield* Effect.sleep(Duration.millis(delayMs));
            return yield* withAutoRetry(baseEffect);
          })
        );

      return withAutoRetry(baseEffect);
    },
    // Auto-retry for transport-level failures (network blip, DNS, TLS).
    // Default-on for idempotent methods (GET/HEAD/OPTIONS) and any
    // request carrying an `Idempotency-Key` header. Mutating methods
    // without that header are never retried — at-most-once semantics.
    (baseEffect) =>
      Effect.gen(function* () {
        const runtime = yield* StraitRuntimeTag;
        const transport = runtime.config.autoRetry?.transport;
        // Opt-out: `transport: { enabled: false }`. Default = on.
        if (transport?.enabled === false) {
          return yield* baseEffect;
        }
        if (!isRetryableMethod(options.method, options.headers ?? {})) {
          return yield* baseEffect;
        }
        const schedule = buildRetrySchedule<StraitSdkError>({
          attempts: transport?.maxAttempts ?? 3,
          delayMs: transport?.initialDelayMs ?? 250,
          maxDelayMs: transport?.maxDelayMs ?? 5000,
          jitter: "full",
          shouldRetry: (err) => err._tag === "TransportError",
        });
        return yield* Effect.retry(baseEffect, schedule);
      })
  );
