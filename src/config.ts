import { Match, Schema } from "effect";

import { parseSafeUrl } from "./internal/url/validate";

const trailingSlashPattern = /\/+$/;

/**
 * Schema describing the supported authentication modes for the Strait API.
 *
 * - `bearer` -- standard OAuth 2.0 bearer token
 * - `apiKey` -- project-scoped API key (sent as `Bearer`)
 * - `runToken` -- short-lived token scoped to a single run
 */
export const AuthModeSchema = Schema.Union(
  Schema.Struct({
    type: Schema.Literal("bearer"),
    token: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("apiKey"),
    token: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("runToken"),
    token: Schema.String,
  })
);

/**
 * Schema for the top-level SDK client configuration object.
 *
 * Validates `baseUrl`, `auth`, and optional `defaultHeaders` / `timeoutMs` /
 * `debug` transport logging.
 */
export const StraitClientConfigSchema = Schema.Struct({
  baseUrl: Schema.String.pipe(
    Schema.filter((s) => parseSafeUrl(s).ok, {
      message: () =>
        "baseUrl must be an https:// URL (http:// is only allowed for localhost)",
    })
  ),
  auth: AuthModeSchema,
  defaultHeaders: Schema.optional(
    Schema.Record({ key: Schema.String, value: Schema.String })
  ),
  timeoutMs: Schema.optional(
    Schema.Number.pipe(Schema.int(), Schema.positive())
  ),
  debug: Schema.optional(Schema.Boolean),
  validateSchemas: Schema.optional(Schema.Boolean),
  deduplicateGets: Schema.optional(Schema.Boolean),
  /**
   * Inject W3C trace context (`traceparent`/`tracestate`/`baggage`) into
   * outbound requests when `@opentelemetry/api` is installed and a span is
   * active. Defaults to enabled; set `false` to disable. No-op when OTel is
   * absent or no span is active.
   */
  tracePropagation: Schema.optional(Schema.Boolean),
  autoRetry: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
      maxRetries: Schema.optional(
        Schema.Number.pipe(Schema.int(), Schema.positive())
      ),
      maxRetryAfterMs: Schema.optional(Schema.Number.pipe(Schema.positive())),
      transport: Schema.optional(
        Schema.Struct({
          enabled: Schema.optional(Schema.Boolean),
          maxAttempts: Schema.optional(
            Schema.Number.pipe(Schema.int(), Schema.positive())
          ),
          initialDelayMs: Schema.optional(
            Schema.Number.pipe(Schema.positive())
          ),
          maxDelayMs: Schema.optional(Schema.Number.pipe(Schema.positive())),
        })
      ),
    })
  ),
  circuitBreaker: Schema.optional(
    Schema.Struct({
      failureThreshold: Schema.optional(
        Schema.Number.pipe(Schema.int(), Schema.positive())
      ),
      resetTimeoutMs: Schema.optional(Schema.Number.pipe(Schema.positive())),
      halfOpenMaxAttempts: Schema.optional(
        Schema.Number.pipe(Schema.int(), Schema.positive())
      ),
    })
  ),
});

/** Discriminated union of authentication mode shapes. */
export type AuthMode = Schema.Schema.Type<typeof AuthModeSchema>;

/** Raw (encoded) input accepted by {@link createClient}. */
export type StraitClientConfigInput = Schema.Schema.Encoded<
  typeof StraitClientConfigSchema
>;

/** Decoded and validated SDK client configuration. */
export type StraitClientConfig = Schema.Schema.Type<
  typeof StraitClientConfigSchema
>;

/**
 * Strips trailing slashes from a base URL so path concatenation produces
 * clean URLs.
 */
export const normalizeBaseUrl = (baseUrl: string): string =>
  baseUrl.replace(trailingSlashPattern, "");

/**
 * Produces the `Authorization` header value for the given auth mode.
 *
 * All three modes currently emit a `Bearer` prefix; the distinction exists
 * so backends can apply mode-specific access control rules.
 */
export const getAuthorizationHeader = (auth: AuthMode): string =>
  Match.value(auth.type).pipe(
    Match.when("apiKey", () => `Bearer ${auth.token}`),
    Match.when("bearer", () => `Bearer ${auth.token}`),
    Match.when("runToken", () => `Bearer ${auth.token}`),
    Match.exhaustive
  );
