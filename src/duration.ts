/**
 * Durations, for every part of the SDK: the type a user writes and the one parser of it. This module imports nothing,
 * so the client, the worker, the workflow code and `@strait/react` carry it alone.
 *
 * @module
 */

/**
 * A length of time: milliseconds as a number, or a number with a unit: `ms`, `s`, `m`, `h` or `d`.
 *
 * @example
 * ```ts
 * import type { Duration } from "@strait/ts";
 *
 * const coolOff: Duration = "10m";
 * const short: Duration = 1500;
 * ```
 */
export type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`;

const UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};
const PATTERN = /^(?<amount>\d+(?:\.\d+)?)(?<unit>ms|s|m|h|d)$/u;

/** The longest delay of a timer in JavaScript: a longer one fires at once. */
export const LONGEST_TIMER_MS = 2_147_483_647;

/** How a duration is written, for the fix in an error. */
export const DURATION_FORM =
  'a number of milliseconds, or a number and ms, s, m, h or d, such as "30s"';

/** The milliseconds of a duration, not rounded and not checked; `undefined` for what is no duration. */
export const durationToMs = (value: unknown): number | undefined => {
  if (typeof value === "number") {
    return value;
  }
  const match = typeof value === "string" ? PATTERN.exec(value) : null;
  if (match === null) {
    return;
  }
  const { amount = "", unit = "" } = match.groups ?? {};
  return Number(amount) * (UNITS[unit] ?? 1);
};

/** What is wrong with a duration option, and the fix. */
export interface DurationProblem {
  readonly fix: string;
  readonly what: string;
}

/** The values a duration option takes, in milliseconds. */
export interface DurationRange {
  /** Default: 0. */
  readonly least?: number;
  /** Default: any finite number. */
  readonly most?: number;
}

/** `90s` for 90 000: the largest unit that gives a whole number. */
export const inWords = (ms: number): string => {
  let words = `${ms}ms`;
  for (const [unit, size] of Object.entries(UNITS)) {
    if (ms >= size && ms % size === 0) {
      words = `${ms / size}${unit}`;
    }
  }
  return words;
};

/**
 * The whole milliseconds of the duration option `name`, or what is wrong with it. The problem names the option and
 * does not repeat a text, which may be a secret in the wrong place.
 */
export const readDuration = (
  name: string,
  value: unknown,
  { least = 0, most = Number.MAX_VALUE }: DurationRange = {}
): number | DurationProblem => {
  const ms = durationToMs(value);
  if (ms === undefined) {
    return {
      what: `${name} is not a duration`,
      fix: `Pass ${name} as ${DURATION_FORM}`,
    };
  }
  if (ms >= least && ms <= most) {
    return Math.round(ms);
  }
  const range =
    most < Number.MAX_VALUE
      ? `from ${inWords(least)} to ${inWords(most)}`
      : `of ${inWords(least)} or more`;
  return {
    what: `${name} is ${ms} ms`,
    fix: `Pass ${name} as a duration ${range}: ${DURATION_FORM}`,
  };
};
