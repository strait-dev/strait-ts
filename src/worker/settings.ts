/**
 * The checks of the settings of `createWorker`. A setting the worker cannot use stops `start()`, with the name of the
 * option and of its environment variable. No message repeats the value: it may be a secret in the wrong place.
 *
 * @module
 */
import { Effect } from "effect";

import type { WorkerError } from "./errors";
import { configError } from "./errors";
import type { ReconnectConfig } from "./worker";
import { DEFAULT_RECONNECT } from "./worker";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const HEADER_TEXT = /^[\u0021-\u007e]+$/u;
/** The longest delay of a timer in JavaScript. */
const LONGEST_TIMER_MS = 2_147_483_647;

/** Checks that the API key can go in a header, which a line break or a space at its end cannot. */
export const checkApiKey = (
  apiKey: string
): Effect.Effect<void, WorkerError> =>
  HEADER_TEXT.test(apiKey)
    ? Effect.void
    : Effect.fail(
        configError(
          "The API key has a space, a line break or another character that no key has",
          "Set STRAIT_API_KEY, or the apiKey option, to the key alone"
        )
      );

const urlOf = (text: string): URL | undefined => {
  try {
    return new URL(text);
  } catch {
    // No URL: refused below.
  }
};

/** Checks the URL of the REST API: https, or http for a local server, as the run token goes there. */
export const checkApiUrl = (
  apiUrl: string
): Effect.Effect<string, WorkerError> => {
  const url = urlOf(apiUrl);
  const fix =
    "Set STRAIT_API_URL or STRAIT_BASE_URL, or the apiUrl option, to an https:// URL such as https://api.strait.dev; plain http:// is only for localhost";
  if (url === undefined) {
    return Effect.fail(configError("The API URL is not a URL", fix));
  }
  return url.protocol === "https:" ||
    (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname))
    ? Effect.succeed(apiUrl)
    : Effect.fail(
        configError(
          `The API URL uses ${url.protocol} for a host that is not local`,
          fix
        )
      );
};

/** A secret that is given but empty would turn the signature check off without a word. */
export const checkSigningSecret = (
  secret: string | readonly string[] | undefined
): Effect.Effect<void, WorkerError> => {
  const given = typeof secret === "string" ? [secret] : secret;
  return given === undefined || given.some((each) => each.trim() !== "")
    ? Effect.void
    : Effect.fail(
        configError(
          "The signingSecret option is empty, so no call would be checked",
          "Pass the signing secret of the endpoint, or leave signingSecret out to read STRAIT_SIGNING_SECRET"
        )
      );
};

export const checkQueues = (
  queues: readonly string[]
): Effect.Effect<readonly string[], WorkerError> =>
  queues.some((queue) => queue.trim() === "")
    ? Effect.fail(
        configError(
          "The queues option has a queue without a name",
          'Pass the names of the queues, such as queues: ["default"]'
        )
      )
    : Effect.succeed(queues);

const numberIn = (
  name: string,
  value: number,
  least: number,
  most: number,
  unit = "a number of milliseconds"
): Effect.Effect<number, WorkerError> =>
  value >= least && value <= most
    ? Effect.succeed(value)
    : Effect.fail(
        configError(
          `${name} is ${value}`,
          `Pass ${name} as ${unit} from ${least}${Number.isFinite(most) ? ` to ${most}` : ""}`
        )
      );

export const heartbeatOf = (value: number) =>
  numberIn("heartbeatIntervalMs", value, 1, LONGEST_TIMER_MS);

export const drainTimeoutOf = (value: number) =>
  numberIn("drainTimeoutMs", value, 0, Number.POSITIVE_INFINITY);

/** The reconnect curve: the given fields, and the default of each field left out or `undefined`. */
export const reconnectOf = (
  given: Partial<ReconnectConfig>
): Effect.Effect<ReconnectConfig, WorkerError> =>
  Effect.gen(function* () {
    const {
      initialDelayMs = DEFAULT_RECONNECT.initialDelayMs,
      maxDelayMs = DEFAULT_RECONNECT.maxDelayMs,
      jitter = DEFAULT_RECONNECT.jitter,
      maxAttempts,
    } = given;
    if (maxAttempts !== undefined && !(maxAttempts >= 0)) {
      return yield* configError(
        `reconnect.maxAttempts is ${maxAttempts}`,
        "Pass reconnect.maxAttempts as a whole number, or leave it out to try for ever"
      );
    }
    return {
      initialDelayMs: yield* numberIn(
        "reconnect.initialDelayMs",
        initialDelayMs,
        0,
        LONGEST_TIMER_MS
      ),
      maxDelayMs: yield* numberIn(
        "reconnect.maxDelayMs",
        maxDelayMs,
        0,
        LONGEST_TIMER_MS
      ),
      jitter: yield* numberIn("reconnect.jitter", jitter, 0, 1, "a number"),
      maxAttempts,
    };
  });
