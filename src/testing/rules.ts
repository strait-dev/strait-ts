/**
 * The rules of the server that the test engine follows and the core does not hold: how an event filter matches a
 * payload, and how long a failed try or a failed call waits. Each is written after the server's own code
 * (`internal/eventfilter` and `domain.RetryPolicy`), without the random part.
 *
 * @module
 * @internal
 */
import type * as Wire from "../workflow/protocol/wire";

/** The field at a dot separated path of a payload, or `undefined` when it is not there. */
const fieldAt = (payload: unknown, path: string): unknown => {
  let current: unknown = payload;
  for (const part of path.split(".")) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, part)
    ) {
      return;
    }
    current = (current as Readonly<Record<string, unknown>>)[part];
  }
  return current;
};

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u;

/** The text Strait compares a field by: `<nil>` for null or absent, the string itself, `true` or `false`. */
const textOf = (value: unknown): string => {
  if (value === undefined || value === null) {
    return "<nil>";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  // An object or a list is never the text of a condition.
  return "\u0000";
};

/** Whether a field equals the text of a condition: a number by value, everything else by its text. */
const equalsText = (value: unknown, text: unknown): boolean => {
  const wanted = typeof text === "string" ? text : textOf(text);
  if (typeof value === "number") {
    return NUMBER.test(wanted) && Number(wanted) === value;
  }
  return textOf(value) === wanted;
};

const conditions = (
  filter: Readonly<Record<string, unknown>>,
  name: "eq" | "ne"
): readonly (readonly [string, unknown])[] => {
  const list = filter[name];
  return Array.isArray(list)
    ? list.filter(
        (item): item is readonly [string, unknown] =>
          Array.isArray(item) && typeof item[0] === "string"
      )
    : [];
};

/**
 * Whether an event payload fits the filter of a wait: every `eq` holds, no `ne` holds, and every `has` path is
 * there. No filter fits every payload; a payload that is not an object fits only no filter.
 *
 * @internal
 */
export const fits = (
  filter: Readonly<Record<string, unknown>> | undefined,
  payload: unknown
): boolean => {
  if (filter === undefined) {
    return true;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return false;
  }
  const has = Array.isArray(filter.has) ? filter.has : [];
  return (
    conditions(filter, "eq").every(([path, text]) =>
      equalsText(fieldAt(payload, path), text)
    ) &&
    conditions(filter, "ne").every(
      ([path, text]) => !equalsText(fieldAt(payload, path), text)
    ) &&
    has.every(
      (path: unknown) =>
        typeof path === "string" && fieldAt(payload, path) !== undefined
    )
  );
};

/** The default retry policy of a workflow: 3 tries, exponential from 1 second. */
export const DEFAULT_ATTEMPTS = 3;

const SECOND = 1000;
/** How long a cleanup run may take with the waits between its tries, unless the project sets another time. */
export const CLEANUP_TIMEOUT = 300_000;
const DEFAULT_DELAY_CAP = 3_600_000;
const MAX_CUSTOM_DELAY = 2_592_000_000;

/**
 * The wait before the try that follows try `attempt`, by a retry policy: as the server computes it, with no jitter.
 *
 * @internal
 */
export const retryDelay = (
  policy: Wire.RetryPolicy,
  attempt: number
): number => {
  const tries = Math.max(attempt, 1);
  const initial = Math.max(policy.initial_delay_secs ?? 0, 1) * SECOND;
  const delays = policy.delays_secs ?? [];
  const custom = policy.backoff === "custom" && delays.length > 0;
  let ceiling = (policy.max_delay_secs ?? 0) * SECOND;
  if (ceiling <= 0) {
    ceiling = custom ? MAX_CUSTOM_DELAY : DEFAULT_DELAY_CAP;
  }
  let delay: number;
  if (custom) {
    delay = (delays[Math.min(tries, delays.length) - 1] ?? 1) * SECOND;
  } else if (policy.backoff === "fixed") {
    delay = initial;
  } else if (policy.backoff === "linear") {
    delay = tries <= ceiling / initial ? initial * tries : ceiling;
  } else {
    delay = Math.min(initial * 2 ** (tries - 1), ceiling);
  }
  return Math.max(Math.min(delay, ceiling), SECOND);
};

/** The error types of Strait that another try cannot help. */
const NEVER_RETRIED = new Set([
  "strait.value_too_large",
  "strait.value_limit",
  "strait.not_json",
  "strait.invalid_step",
]);

/**
 * The delay before the next try of a failed try of a step or a cleanup, or `undefined` when it gets none: the step's
 * policy, else the workflow's, as the protocol says. A cleanup has no policy of its own.
 *
 * @internal
 */
export const nextTry = (
  step: Wire.StepWrite,
  attempt: number,
  workflow: Wire.RetryPolicy
): number | undefined => {
  if (
    !(step.type === "run" || step.type === "cleanup") ||
    step.error?.retry === false ||
    NEVER_RETRIED.has(step.error?.type ?? "")
  ) {
    return;
  }
  const policy = step.retry ?? workflow;
  const allowed =
    policy.retry_on === undefined ||
    policy.retry_on.length === 0 ||
    policy.retry_on.includes("job_error");
  if (attempt >= (policy.max_attempts ?? DEFAULT_ATTEMPTS) || !allowed) {
    return;
  }
  const delay = retryDelay(policy, attempt);
  const after = step.error?.retry_after_ms ?? 0;
  return after > 0 ? Math.max(delay, after) : delay;
};
