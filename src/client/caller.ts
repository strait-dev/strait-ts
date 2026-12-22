/**
 * The line of the caller in the errors of the Promise API. An error is made deep inside the SDK, long after the call,
 * so its own stack shows only Effect. The Promise API notes where it was called, and puts that place in the stack.
 * This module imports nothing.
 *
 * @module
 */

/** Where the Promise API was called. */
export interface Caller {
  readonly stack?: string;
}

/** A function of the Promise API that a user calls. */
export type Boundary = (...args: never[]) => unknown;

const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * Makes `console.error` print an error class of Effect as every other error, with its stack and its cause. Effect
 * makes it print the fields only.
 *
 * @example
 * ```ts
 * class LinkLost extends Schema.TaggedError<LinkLost>()("LinkLost", { message: Schema.String }) {
 *   static {
 *     printAsError(LinkLost);
 *   }
 * }
 * ```
 */
export const printAsError = (errorClass: {
  readonly prototype: object;
}): void => {
  Object.defineProperty(errorClass.prototype, INSPECT, {
    configurable: true,
    value: undefined,
  });
};

const FRAME = /^\s+at |@/u;

/**
 * Notes the place that called `boundary`. Call it in `boundary` itself, before anything is awaited: later, and in a
 * function that `boundary` returns the result of, the caller is gone from the stack.
 *
 * @example
 * ```ts
 * const start = () => {
 *   const caller = callerOf(start);
 *   return connect().catch((error) => Promise.reject(atCaller(error, caller)));
 * };
 * ```
 */
export const callerOf = (boundary: Boundary): Caller => {
  const caller: Caller = {};
  if (typeof Error.captureStackTrace === "function") {
    Error.captureStackTrace(caller, boundary);
    return caller;
  }
  return new Error("caller");
};

/** Puts the place of the call in the stack of an error, in place of the inside of the SDK. Gives the same error. */
export const atCaller = <E>(error: E, caller: Caller): E => {
  if (!(error instanceof Error)) {
    return error;
  }
  const frames = (caller.stack ?? "")
    .split("\n")
    .filter((line) => FRAME.test(line));
  if (frames.length > 0) {
    Object.defineProperty(error, "stack", {
      configurable: true,
      enumerable: false,
      value: `${error.name}: ${error.message}\n${frames.join("\n")}`,
      writable: true,
    });
  }
  return error;
};
