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
 * The milliseconds of a duration: 0 to 30 days, a whole number of milliseconds.
 *
 * @internal
 */
export const durationMs = (
  duration: Duration,
  what: string
): Result.Result<number, WorkflowFailure> => {
  let ms: number;
  if (typeof duration === "number") {
    ms = duration;
  } else {
    const match = pattern.exec(duration);
    if (match === null) {
      return Result.fail(
        invalidStep(
          `${what} is "${duration}": write milliseconds, or a number and ms, s, m, h or d.`
        )
      );
    }
    const { amount = "", unit = "" } = match.groups ?? {};
    ms = Number(amount) * (units[unit] ?? 1);
  }
  if (!Number.isFinite(ms) || ms < 0) {
    return Result.fail(
      invalidStep(`${what} is ${ms} ms: a duration is 0 or more.`)
    );
  }
  const whole = Math.round(ms);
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
