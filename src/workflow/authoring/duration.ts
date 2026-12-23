import { Result } from "effect";
import type { Duration } from "../../duration";
import { durationToMs } from "../../duration";
import type { WorkflowFailure } from "../errors";
import { clientError, invalidStep } from "../errors";
import { ErrorType } from "../protocol/errors";
import { Limits } from "../protocol/limits";

/**
 * The milliseconds of a duration: 0 to 30 days, a whole number of milliseconds.
 *
 * @internal
 */
export const durationMs = (
  duration: Duration,
  what: string
): Result.Result<number, WorkflowFailure> => {
  const ms = durationToMs(duration);
  if (ms === undefined) {
    return Result.fail(
      invalidStep(
        `${what} is "${duration}": write milliseconds, or a number and ms, s, m, h or d.`
      )
    );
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
