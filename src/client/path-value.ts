/**
 * The check of every value that goes into the path of a request, before anything is sent. The client, the run API
 * and `@strait/react` share it, so it imports nothing.
 *
 * @module
 */

const ONLY_DOTS = /^\.+$/u;
const HALF_A_CHARACTER = /\p{Surrogate}/u;

/** Why a value cannot be one part of a path, or `undefined` when it can. */
export const pathProblem = (value: string): string | undefined => {
  if (value === "") {
    return "is empty";
  }
  if (ONLY_DOTS.test(value)) {
    return "is only dots";
  }
  if (HALF_A_CHARACTER.test(value)) {
    return "is not valid text";
  }
};
