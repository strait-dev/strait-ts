/**
 * The error types that Strait and its clients give to steps and runs, as `errors.json` lists them.
 *
 * @internal
 */
export const ErrorType = {
  branchCanceled: "strait.branch_canceled",
  targetNotFound: "strait.target_not_found",
  depthExceeded: "strait.depth_exceeded",
  quotaExceeded: "strait.quota_exceeded",
  waitTooLong: "strait.wait_too_long",
  childFailed: "strait.child_failed",
  valueTooLarge: "strait.value_too_large",
  valueLimit: "strait.value_limit",
  valueUnavailable: "strait.value_unavailable",
  notJson: "strait.not_json",
  invalidStep: "strait.invalid_step",
  tooManySteps: "strait.too_many_steps",
  unsupportedStepType: "strait.unsupported_step_type",
  protocolError: "strait.protocol_error",
  cleanupFailed: "strait.cleanup_failed",
} as const;

/** One of the error types of Strait. @internal */
export type ErrorTypeName = (typeof ErrorType)[keyof typeof ErrorType];

/** The page of the docs that explains an error type or code. @internal */
export const docsLink = (code: string): string =>
  `https://docs.strait.dev/errors/${code}`;
