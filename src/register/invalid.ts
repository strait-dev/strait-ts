/**
 * The error of an option of registration.
 *
 * @module
 */
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";

/** A `strait.invalid_config` error that names the option. */
export const invalid = (field: string, what: string): StraitError =>
  straitError("strait.invalid_config", what, { field });
