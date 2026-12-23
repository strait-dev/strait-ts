/**
 * What a call says that ran past its deadline or its timeout: one text for the worker and for the test helpers.
 *
 * @module
 */
export const pastDeadline = (ms: number, kind: "job" | "tool"): string =>
  `The call passed its deadline or timeout after ${ms} ms, and its signal was aborted. Fix: make the ${kind} faster, or raise its timeout`;
