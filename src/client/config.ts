/**
 * The options of a client, and how they are checked.
 *
 * @module
 */
import { Effect, Option, Redacted, Schema } from "effect";
import { readDuration } from "../duration";
import { renamedOption } from "../renamed";
import { apiUrlFromEnv, envString } from "../strait-env";
import { isBrowser } from "./browser";
import type { StraitError } from "./errors";
import { straitError } from "./errors";
import type { ClientSettings } from "./http";
import type { ClientOptions } from "./types";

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

const Options = Schema.Struct({
  apiUrl: Schema.String.check(
    Schema.makeFilter(isAllowedUrl, {
      message:
        "must be an https:// URL (http:// only for localhost), such as https://api.strait.dev",
    })
  ),
  apiKey: Schema.optional(
    Schema.String.check(
      Schema.makeFilter((value: string) => value.trim().length > 0, {
        message: "must not be empty",
      })
    )
  ),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  retry: Schema.optional(
    Schema.Struct({
      maxRetries: Schema.optional(NonNegativeInt),
    })
  ),
});

const decodeOptions = Schema.decodeUnknownEffect(Options);

const FIRST_PATH = /\["?(?<name>[A-Za-z]+)"?\]/u;
const TRAILING_SLASHES = /\/+$/u;

const firstPath = (error: Schema.SchemaError): string | undefined =>
  FIRST_PATH.exec(error.message)?.groups?.name;

const invalidConfig = (field: string, what: string): StraitError =>
  straitError("strait.invalid_config", what, { field });

/** The key and the URL in the page of a browser: never a key, and always the URL of a route that adds it. */
const pageAccess = Effect.fnUntraced(function* (options: ClientOptions) {
  if (options.apiKey !== undefined) {
    return yield* invalidConfig(
      "apiKey",
      "The client got the apiKey option in a browser, where everybody can read it. Leave apiKey out, set apiUrl to a route of your server that adds the API key, and send what that route checks, such as a session token, with the headers option"
    );
  }
  if (options.apiUrl === undefined) {
    return yield* invalidConfig(
      "apiUrl",
      "The client has no apiUrl. A browser has no environment variables: set apiUrl to a route of your server that adds the API key"
    );
  }
  return { apiKey: undefined, apiUrl: options.apiUrl };
});

/** The key and the URL of the options, else those of `STRAIT_API_KEY` and `STRAIT_API_URL`. */
const serverAccess = Effect.fnUntraced(
  function* (options: ClientOptions) {
    const apiKey =
      options.apiKey ??
      Option.getOrUndefined(yield* envString("STRAIT_API_KEY"));
    if (apiKey === undefined) {
      return yield* invalidConfig(
        "apiKey",
        "The client has no API key. Pass the apiKey option, or set STRAIT_API_KEY"
      );
    }
    if (apiKey === "") {
      return yield* invalidConfig(
        "apiKey",
        "The apiKey option of the client is empty. Pass an API key, or leave apiKey out and set STRAIT_API_KEY"
      );
    }
    return { apiKey, apiUrl: options.apiUrl ?? (yield* apiUrlFromEnv) };
  },
  Effect.catchTag("ConfigError", (error) =>
    Effect.fail(
      invalidConfig(
        "apiKey",
        `The environment could not be read (${error.message}). Pass the options apiKey and apiUrl, or set STRAIT_API_KEY and STRAIT_API_URL`
      )
    )
  )
);

/** The milliseconds of a duration option, whose field is the first name of its path. */
const durationOption = Effect.fnUntraced(function* (
  name: string,
  value: unknown,
  least: number
) {
  const read = readDuration(name, value, { least });
  return typeof read === "number"
    ? read
    : yield* invalidConfig(
        name.split(".")[0] ?? name,
        `The client options are not valid: ${read.what}. ${read.fix}`
      );
});

/**
 * Checks the options of a client, and reads what they leave out from the environment. The API key is kept as a
 * redacted value.
 */
export const resolveSettings = Effect.fn("resolveSettings")(function* (
  options: ClientOptions
) {
  const renamed = renamedOption("client", options, "The client");
  if (renamed !== undefined) {
    return yield* invalidConfig(renamed.old, `${renamed.what}. ${renamed.fix}`);
  }
  const access = yield* isBrowser()
    ? pageAccess(options)
    : serverAccess(options);
  const decoded = yield* decodeOptions({ ...options, ...access }).pipe(
    Effect.mapError((error) => {
      const text =
        access.apiKey === undefined
          ? error.message
          : error.message.replaceAll(access.apiKey, "<redacted>");
      const field = firstPath(error);
      const variable =
        field === "apiUrl" && options.apiUrl === undefined
          ? " The value comes from STRAIT_API_URL or STRAIT_BASE_URL"
          : "";
      return straitError(
        "strait.invalid_config",
        `The client options are not valid: ${text}${variable}`,
        { field }
      );
    })
  );
  const settings: ClientSettings = {
    apiUrl: decoded.apiUrl.replace(TRAILING_SLASHES, ""),
    token:
      decoded.apiKey === undefined ? undefined : Redacted.make(decoded.apiKey),
    headers: decoded.headers ?? {},
    timeoutMs: yield* durationOption("timeout", options.timeout ?? "30s", 1),
    maxRetries: decoded.retry?.maxRetries ?? 3,
    maxDelayMs: yield* durationOption(
      "retry.maxDelay",
      options.retry?.maxDelay ?? "30s",
      0
    ),
  };
  return settings;
});
