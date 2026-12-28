/**
 * The checks of the settings of `createWorker`. A setting the worker cannot use stops `start()`, with the name of the
 * option and of its environment variable. No message repeats the value: it may be a secret in the wrong place.
 *
 * @module
 */
import { Effect } from "effect";

import type { Duration, DurationRange } from "../duration";
import { LONGEST_TIMER_MS, readDuration } from "../duration";
import { ALLOW_HTTP_HINT, isSafeAddress } from "../plain-http";
import { renamedOption } from "../renamed";
import { API_URL_HINT } from "../strait-env";
import type { WorkerError } from "./errors";
import { configError } from "./errors";
import type { ReconnectConfig } from "./reconnect";
import type { ReconnectCurve } from "./worker";
import { DEFAULT_RECONNECT } from "./worker";

const HEADER_TEXT = /^[\u0021-\u007e]+$/u;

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

/** Checks the URL of the REST API, as the run token goes there: see {@link isSafeAddress}. */
export const checkApiUrl = (
  apiUrl: string | undefined,
  allowHttp: boolean
): Effect.Effect<string, WorkerError> => {
  if (apiUrl === undefined) {
    return Effect.fail(
      configError(
        "The worker has no API URL",
        `Pass the apiUrl option, or ${API_URL_HINT}`
      )
    );
  }
  const url = urlOf(apiUrl);
  const fix = `Set STRAIT_API_URL or STRAIT_BASE_URL, or the apiUrl option, to an https:// URL such as https://strait.example.com. ${ALLOW_HTTP_HINT}`;
  if (url === undefined) {
    return Effect.fail(configError("The API URL is not a URL", fix));
  }
  return isSafeAddress(url, allowHttp)
    ? Effect.succeed(apiUrl)
    : Effect.fail(
        configError(
          `The API URL uses ${url.protocol} for a host that is not local`,
          fix
        )
      );
};

/** A setting that holds a signing secret, for its message. */
interface SecretSetting {
  readonly option: string;
  readonly variable: string;
  readonly whose: string;
}

/** The secret of the calls of jobs. */
export const JOB_SECRET: SecretSetting = {
  option: "signingSecret",
  variable: "STRAIT_SIGNING_SECRET",
  whose: "the endpoint",
};

/** The secret of the workflow calls. */
export const WORKER_SECRET: SecretSetting = {
  option: "workerSigningSecret",
  variable: "STRAIT_WORKER_SIGNING_SECRET",
  whose: "workers",
};

/** A secret that is given but empty would turn the signature check off without a word. */
export const checkSigningSecret = (
  { option, variable, whose }: SecretSetting,
  secret: string | readonly string[] | undefined
): Effect.Effect<void, WorkerError> => {
  const given = typeof secret === "string" ? [secret] : secret;
  return given === undefined || given.some((each) => each.trim() !== "")
    ? Effect.void
    : Effect.fail(
        configError(
          `The ${option} option is empty, so no call would be checked`,
          `Pass the signing secret of ${whose}, or leave ${option} out to read ${variable}`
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
