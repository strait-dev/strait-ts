/**
 * The options that have another name since 0.8.0. The types refuse an old name; this table refuses it at run time, in
 * JavaScript and in options built elsewhere, where it would be ignored in silence. This module imports nothing.
 *
 * A new row is one line: the old name and the new one, with a dot for a field of a field. It goes into
 * `docs/migrate-0.8.md` too, which `test/renamed.test.ts` checks.
 *
 * @module
 */
export const RENAMED = {
  client: {
    baseUrl: "apiUrl",
    timeoutMs: "timeout",
    "retry.attempts": "retry.maxRetries",
    "retry.maxDelayMs": "retry.maxDelay",
  },
  connection: { intervalMs: "pollInterval" },
  memory: { ttlSecs: "ttl" },
  progress: { etaSecs: "eta" },
  retry: {
    "retry.delaysSecs": "retry.delays",
    "retry.delays_secs": "retry.delays",
    "retry.giveUpAfterSecs": "retry.giveUpAfter",
    "retry.give_up_after_secs": "retry.giveUpAfter",
    "retry.initialDelaySecs": "retry.initialDelay",
    "retry.initial_delay_secs": "retry.initialDelay",
    "retry.jitter_pct": "retry.jitterPct",
    "retry.maxDelaySecs": "retry.maxDelay",
    "retry.max_attempts": "retry.maxAttempts",
    "retry.max_delay_secs": "retry.maxDelay",
    "retry.retry_on": "retry.retryOn",
  },
  runApi: { baseUrl: "apiUrl", timeoutMs: "timeout" },
  serve: { secret: "signingSecret" },
  streams: { baseUrl: "url" },
  tool: { describe: "description", timeoutMs: "timeout" },
  triggerJob: { jobId: "job", payload: "input" },
  wait: { intervalMs: "pollInterval", timeoutMs: "timeout" },
  worker: {
    drainTimeoutMs: "drainTimeout",
    heartbeatIntervalMs: "heartbeatInterval",
    "reconnect.initialDelayMs": "reconnect.initialDelay",
    "reconnect.maxDelayMs": "reconnect.maxDelay",
  },
  workflow: {
    budgetMs: "budget",
    runTimeoutMs: "runTimeout",
    timeoutMs: "callTimeout",
  },
} as const satisfies Readonly<Record<string, Readonly<Record<string, string>>>>;

/** An old name whose value was in seconds. The new one takes a duration, where a number is in milliseconds. */
const IN_SECONDS = /secs$/iu;

/** An old name that was found, and what to say about it. */
export interface RenamedOption {
  readonly fix: string;
  readonly old: string;
  readonly what: string;
}

const hasPath = (options: unknown, path: string): boolean => {
  let at = options;
  for (const name of path.split(".")) {
    if (typeof at !== "object" || at === null || !(name in at)) {
      return false;
    }
    at = (at as Readonly<Record<string, unknown>>)[name];
  }
  return true;
};

/**
 * The first old name in `options`, or `undefined`. `who` starts the sentence, such as `The client`. A name that is
 * there with the value `undefined` counts: its value may come from a variable that is set only in production.
 */
export const renamedOption = (
  place: keyof typeof RENAMED,
  options: unknown,
  who: string
): RenamedOption | undefined => {
  for (const [old, now] of Object.entries(RENAMED[place])) {
    if (hasPath(options, old)) {
      return {
        old,
        what: `${who} has no option ${old} since 0.8: it is ${now} now`,
        fix: `Rename ${old} to ${now} and ${IN_SECONDS.test(old) ? 'write its seconds as a duration, such as "30s"' : "keep its value"}`,
      };
    }
  }
};
