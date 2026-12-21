/**
 * The options of a client, and how they are checked.
 *
 * @module
 */
import { Effect, Redacted, Schema } from "effect";
import { straitError } from "./errors";
import type { ClientSettings } from "./http";

/**
 * How a client reaches the Strait API.
 *
 * @example
 * ```ts
 * import { createClient, type ClientOptions } from "@strait/ts";
 *
 * const options: ClientOptions = {
 *   baseUrl: "https://api.strait.dev",
 *   apiKey: "strait_...",
 *   timeoutMs: 10_000,
 *   retry: { attempts: 5 },
 * };
 * const client = createClient(options);
 * ```
 */
export interface ClientOptions {
  /** The API key, sent as a bearer token. It is never logged or put in an error. */
  readonly apiKey: string;
  /** The URL of the Strait API: `https://`, or `http://` for localhost only. */
  readonly baseUrl: string;
  /** Headers sent with every request. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Retries of `429`, `503` and network failures. */
  readonly retry?:
    | {
        /** How many times a call is retried. Default 3; 0 turns retries off. */
        readonly attempts?: number | undefined;
        /** The longest wait before a retry, in milliseconds. A longer `Retry-After` is not waited for. Default 30000. */
        readonly maxDelayMs?: number | undefined;
      }
    | undefined;
  /** How long one attempt of a call may take, in milliseconds. Default 30000. */
  readonly timeoutMs?: number | undefined;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const isAllowedUrl = (value: string): boolean => {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))
  );
};

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

const Options = Schema.Struct({
  baseUrl: Schema.String.check(
    Schema.makeFilter(isAllowedUrl, {
      message:
        "must be an https:// URL (http:// only for localhost), such as https://api.strait.dev",
    })
  ),
  apiKey: Schema.String.check(
    Schema.makeFilter((value: string) => value.trim().length > 0, {
      message: "must not be empty",
    })
  ),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  timeoutMs: Schema.optional(PositiveInt),
  retry: Schema.optional(
    Schema.Struct({
      attempts: Schema.optional(NonNegativeInt),
      maxDelayMs: Schema.optional(NonNegativeInt),
    })
  ),
});

const decodeOptions = Schema.decodeUnknownEffect(Options);

const FIRST_PATH = /\["?(?<name>[A-Za-z]+)"?\]/u;
const TRAILING_SLASHES = /\/+$/u;

const firstPath = (error: Schema.SchemaError): string | undefined =>
  FIRST_PATH.exec(error.message)?.groups?.name;

/** Checks the options of a client. The API key is kept as a redacted value. */
export const resolveSettings = Effect.fn("resolveSettings")(function* (
  options: ClientOptions
) {
  const decoded = yield* decodeOptions(options).pipe(
    Effect.mapError((error) =>
      straitError(
        "strait.invalid_config",
        `The client options are not valid: ${error.message.replace(options.apiKey, "<redacted>")}`,
        { field: firstPath(error) }
      )
    )
  );
  const settings: ClientSettings = {
    baseUrl: decoded.baseUrl.replace(TRAILING_SLASHES, ""),
    token: Redacted.make(decoded.apiKey),
    headers: decoded.headers ?? {},
    timeoutMs: decoded.timeoutMs ?? 30_000,
    attempts: decoded.retry?.attempts ?? 3,
    maxDelayMs: decoded.retry?.maxDelayMs ?? 30_000,
  };
  return settings;
});
