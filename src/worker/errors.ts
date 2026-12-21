/**
 * The errors of the worker. A {@link WorkerError} stops the worker; every other failure of a call
 * becomes the call's result and the worker goes on.
 *
 * @module
 */
import { Schema } from "effect";

import type { ErrorRule } from "./protocol";

const DOCS = "https://docs.strait.dev/errors/";

/**
 * Why a worker stopped and will not connect again on its own: a bad key, a protocol version the
 * gateway refuses, a worker id in use, a connection limit, a broken option, or reconnects used up.
 * `code` is stable; `message` says what was wrong and how to fix it.
 *
 * @example
 * ```ts
 * import { createWorker, WorkerError } from "@strait/ts/worker"
 *
 * const worker = createWorker({ jobs: [] })
 * worker.closed.catch((error: unknown) => {
 *   if (error instanceof WorkerError && error.code === "upgrade_required") {
 *     console.error(error.message)
 *   }
 * })
 * ```
 */
export class WorkerError extends Schema.TaggedError<
  WorkerError,
  { readonly brand: unique symbol }
>()("WorkerError", {
  /** A stable code, such as `auth_failed` or `upgrade_required`. */
  code: Schema.String,
  /** What went wrong and the fix, with a link to the page of the code. */
  message: Schema.String,
  /** The oldest protocol version the gateway accepts, for the version codes. */
  minimumVersion: Schema.optional(Schema.String),
  /** The newest protocol version the gateway accepts, for the version codes. */
  maximumVersion: Schema.optional(Schema.String),
}) {}

/** Builds the message of an error: what was wrong, the fix and the page of the code. */
export const describe = (what: string, fix: string, code: string): string =>
  `${what}. Fix: ${fix}. See ${DOCS}${code}`;

/** The {@link WorkerError} for a refusal of the gateway that stops the worker. */
export const stopError = (
  rule: ErrorRule,
  detail: {
    readonly message: string;
    readonly minimumVersion: string;
    readonly maximumVersion: string;
  }
): WorkerError => {
  const versions =
    detail.minimumVersion === "" && detail.maximumVersion === ""
      ? ""
      : ` (the gateway accepts ${detail.minimumVersion} to ${detail.maximumVersion})`;
  const said = detail.message === "" ? "" : `: ${detail.message}`;
  return WorkerError.make({
    code: rule.code,
    message: describe(`${rule.what}${said}${versions}`, rule.fix, rule.code),
    ...(detail.minimumVersion === ""
      ? {}
      : { minimumVersion: detail.minimumVersion }),
    ...(detail.maximumVersion === ""
      ? {}
      : { maximumVersion: detail.maximumVersion }),
  });
};

/** The {@link WorkerError} for options the worker cannot start with. */
export const configError = (what: string, fix: string): WorkerError =>
  WorkerError.make({
    code: "worker_config_invalid",
    message: describe(what, fix, "worker_config_invalid"),
  });
