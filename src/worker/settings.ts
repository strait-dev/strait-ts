/**
 * The checks of the settings of `createWorker`. A setting the worker cannot use stops `start()`, with the name of the
 * option and of its environment variable. No message repeats the value: it may be a secret in the wrong place.
 *
 * @module
 */
import { Effect } from "effect";

import type { Duration, DurationRange } from "../duration";
import { LONGEST_TIMER_MS, readDuration } from "../duration";
import { renamedOption } from "../renamed";
import type { WorkerError } from "./errors";
import { configError } from "./errors";
import type { ReconnectCurve } from "./worker";
import { DEFAULT_RECONNECT } from "./worker";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const HEADER_TEXT = /^[\u0021-\u007e]+$/u;

/**
 * When a worker connects again: after a delay that doubles from `initialDelay` to `maxDelay`, with symmetric jitter.
 *
 * @example
 * ```ts
 * import { createWorker, type ReconnectConfig } from "@strait/ts/worker";
 *
 * const reconnect: ReconnectConfig = { initialDelay: "500ms", maxDelay: "1m", jitter: 0.25, maxAttempts: 20 };
 * const worker = createWorker({ jobs: [], reconnect });
 * ```
 */
export interface ReconnectConfig {
  /** The first delay. Default: `"250ms"`. */
  readonly initialDelay?: Duration | undefined;
  /** 0.25, the default, spreads each delay by up to 25% both ways. */
  readonly jitter?: number | undefined;
  /** Stop with `reconnects_exhausted` after this many failed streams in a row. Left out, it tries for ever. */
  readonly maxAttempts?: number | undefined;
  /** The longest delay. Default: `"30s"`. */
  readonly maxDelay?: Duration | undefined;
}

/** Refuses the names the options had before 0.8.0, which would be ignored in silence. */
export const checkRenamed = (
  options: object
): Effect.Effect<void, WorkerError> => {
  const renamed = renamedOption("worker", options, "The worker");
  return renamed === undefined
    ? Effect.void
    : Effect.fail(configError(renamed.what, renamed.fix));
};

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

const durationIn = (
  name: string,
  value: Duration,
  range: DurationRange
): Effect.Effect<number, WorkerError> => {
  const read = readDuration(name, value, range);
  return typeof read === "number"
    ? Effect.succeed(read)
    : Effect.fail(configError(read.what, read.fix));
};

export const heartbeatOf = (value: Duration) =>
  durationIn("heartbeatInterval", value, { least: 1, most: LONGEST_TIMER_MS });

export const drainTimeoutOf = (value: Duration) =>
  durationIn("drainTimeout", value, { most: Number.POSITIVE_INFINITY });

/** The reconnect curve: the given fields, and the default of each field left out or `undefined`. */
export const reconnectOf = (
  given: ReconnectConfig
): Effect.Effect<ReconnectCurve, WorkerError> =>
  Effect.gen(function* () {
    const {
      initialDelay = DEFAULT_RECONNECT.initialDelayMs,
      maxDelay = DEFAULT_RECONNECT.maxDelayMs,
      jitter = DEFAULT_RECONNECT.jitter,
      maxAttempts,
    } = given;
    if (maxAttempts !== undefined && !(maxAttempts >= 0)) {
      return yield* configError(
        `reconnect.maxAttempts is ${maxAttempts}`,
        "Pass reconnect.maxAttempts as a whole number, or leave it out to try for ever"
      );
    }
    if (!(jitter >= 0 && jitter <= 1)) {
      return yield* configError(
        `reconnect.jitter is ${jitter}`,
        "Pass reconnect.jitter as a number from 0 to 1"
      );
    }
    const most = LONGEST_TIMER_MS;
    return {
      initialDelayMs: yield* durationIn(
        "reconnect.initialDelay",
        initialDelay,
        { most }
      ),
      maxDelayMs: yield* durationIn("reconnect.maxDelay", maxDelay, { most }),
      jitter,
      maxAttempts,
    };
  });
