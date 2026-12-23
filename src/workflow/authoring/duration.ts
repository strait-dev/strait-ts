import { Result } from "effect";
import type { WorkflowFailure } from "../errors";
import { clientError, invalidStep } from "../errors";
import { ErrorType } from "../protocol/errors";
import { Limits } from "../protocol/limits";
import type { Duration } from "./types";

const units: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};
const pattern = /^(?<amount>\d+(?:\.\d+)?)(?<unit>ms|s|m|h|d)$/u;

/**
 * The milliseconds of a duration, or why it is none.
 *
 * @internal
 */
export const readDuration = (
  duration: Duration
): Result.Result<number, string> => {
  let ms: number;
  if (typeof duration === "number") {
    ms = duration;
  } else {
    const match = pattern.exec(duration);
    if (match === null) {
      return Result.fail(
        `is "${duration}": write milliseconds, or a number and ms, s, m, h or d.`
      );
    }
    const { amount = "", unit = "" } = match.groups ?? {};
    ms = Number(amount) * (units[unit] ?? 1);
  }
  return Number.isFinite(ms) && ms >= 0
    ? Result.succeed(ms)
    : Result.fail(`is ${ms} ms: a duration is 0 or more.`);
};

/**
 * The milliseconds of a duration: 0 to 30 days, a whole number of milliseconds.
 *
 * @internal
 */
export const durationMs = (
  duration: Duration,
  what: string
): Result.Result<number, WorkflowFailure> => {
  const ms = readDuration(duration);
  if (Result.isFailure(ms)) {
    return Result.fail(invalidStep(`${what} ${ms.failure}`));
  }
  const whole = Math.round(ms.success);
  if (whole > Limits.waitMs) {
    return Result.fail(
      clientError(
        ErrorType.waitTooLong,
        `${what} is ${whole} ms, more than the 30 days a wait may have.`
      )
    );
  }
  return Result.succeed(whole);
};
