/**
 * The retry policy that a person writes, and the one way from it to the wire. A step, `register` and the test engine
 * all use this module, so a field cannot get lost in one of them.
 *
 * @module
 */
import type { Duration, DurationProblem } from "./duration";
import { readDuration } from "./duration";
import { renamedOption } from "./renamed";

/**
 * How often Strait tries again, and how long it waits before each try. A step takes one as `retry` of `step.run`, and
 * a job and a workflow as `retry` of their definition. A step takes the policy of its workflow for each field it leaves out.
 *
 * @example
 * ```ts
 * import type { RetryPolicy } from "@strait/ts";
 *
 * const retry: RetryPolicy = { maxAttempts: 5, backoff: "exponential", initialDelay: "2s", maxDelay: "5m" };
 * ```
 */
export interface RetryPolicy {
  /** How the delay grows. `custom` takes the delays of `delays`. */
  readonly backoff?: "exponential" | "fixed" | "linear" | "custom" | undefined;
  /** The delay before each next try with `backoff: "custom"`, `"1s"` to `"30d"` each. The last one repeats. */
  readonly delays?: readonly Duration[] | undefined;
  /** No try starts later than this after the first one, up to `"30d"`. */
  readonly giveUpAfter?: Duration | undefined;
  /** The delay before the second try, up to `"30d"`. */
  readonly initialDelay?: Duration | undefined;
  /** How much of a delay is random, from 0 to 100 percent. */
  readonly jitterPct?: number | undefined;
  /** How many tries there are, the first one included: 1 to 100. */
  readonly maxAttempts?: number | undefined;
  /** The longest delay, up to `"30d"`. */
  readonly maxDelay?: Duration | undefined;
  /** The kinds of failure that are tried again. */
  readonly retryOn?:
    | readonly ("job_error" | "unreachable" | "crash" | "system_error")[]
    | undefined;
}

/** A policy as the wire has it: whole seconds. @internal */
export interface RetryBody {
  backoff?: "exponential" | "fixed" | "linear" | "custom";
  delays_secs?: readonly number[];
  give_up_after_secs?: number;
  initial_delay_secs?: number;
  jitter_pct?: number;
  max_attempts?: number;
  max_delay_secs?: number;
  retry_on?: readonly (
    | "job_error"
    | "unreachable"
    | "crash"
    | "system_error"
  )[];
}

/** The most delays of a policy. */
const MAX_DELAYS = 100;
const SECOND = 1000;
const LONGEST = 2_592_000_000;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const isProblem = (value: unknown): value is DurationProblem =>
  isObject(value) && "fix" in value;

/** A duration in whole seconds, rounded up. Less than a second is refused: Strait would wait for something else. */
const seconds = (
  name: string,
  value: unknown,
  least = 0
): number | DurationProblem | undefined => {
  if (value === undefined) {
    return;
  }
  const ms = readDuration(`retry.${name}`, value, { least, most: LONGEST });
  if (isProblem(ms)) {
    return ms;
  }
  return ms > 0 && ms < SECOND
    ? {
        what: `retry.${name} is ${ms} ms, less than a second`,
        fix: 'Pass 0, or "1s" or more',
      }
    : Math.ceil(ms / SECOND);
};

const whole = (
  name: string,
  value: number | undefined,
  least: number
): number | DurationProblem | undefined =>
  value === undefined ||
  (Number.isInteger(value) && value >= least && value <= 100)
    ? value
    : {
        what: `retry.${name} is not a whole number from ${least} to 100`,
        fix: "Pass one, such as 5",
      };

const delaysOf = (
  values: readonly Duration[] | undefined
): readonly number[] | DurationProblem | undefined => {
  if (values === undefined) {
    return;
  }
  if (!Array.isArray(values) || values.length > MAX_DELAYS) {
    return {
      what: `retry.delays is not a list of at most ${MAX_DELAYS} durations`,
      fix: 'Pass one, such as ["1s", "10s"]',
    };
  }
  const all: number[] = [];
  for (const [index, value] of values.entries()) {
    // `null` is no duration: a gap in the list is refused like any other wrong value.
    const read = seconds(`delays[${index}]`, value ?? null, SECOND);
    if (typeof read !== "number") {
      return read;
    }
    all.push(read);
  }
  return all;
};

/**
 * The policy in the form of the wire, or what is wrong with it. `who` starts the sentence about an old name, such as
 * `The step "charge"`.
 *
 * @internal
 */
export const retryBody = (
  policy: RetryPolicy,
  who: string
): { readonly body: RetryBody } | DurationProblem => {
  if (!isObject(policy)) {
    return {
      what: "retry is not a retry policy",
      fix: "Pass one, such as { maxAttempts: 5 }",
    };
  }
  const renamed = renamedOption("retry", { retry: policy }, who);
  if (renamed !== undefined) {
    return renamed;
  }
  const fields = {
    max_attempts: whole("maxAttempts", policy.maxAttempts, 1),
    backoff: policy.backoff,
    initial_delay_secs: seconds("initialDelay", policy.initialDelay),
    max_delay_secs: seconds("maxDelay", policy.maxDelay),
    delays_secs: delaysOf(policy.delays),
    jitter_pct: whole("jitterPct", policy.jitterPct, 0),
    retry_on: policy.retryOn,
    give_up_after_secs: seconds("giveUpAfter", policy.giveUpAfter),
  } satisfies Record<keyof RetryBody, unknown>;
  const problem = Object.values(fields).find(isProblem);
  // No field is a problem here, and one that was left out is not sent.
  return (
    problem ?? {
      body: Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined)
      ) as RetryBody,
    }
  );
};
