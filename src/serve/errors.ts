/**
 * The error `serve()` throws when it cannot start. The Promise entry exports it by its shape, from
 * `src/errors.ts`.
 *
 * @module
 */
import { Schema } from "effect";

/**
 * `serve()` could not start. `code` is stable and `message` says the fix.
 *
 * @example
 * ```ts
 * import { serve, ServeConfigError } from "@strait/ts/serve";
 *
 * try {
 *   serve({ jobs: [] });
 * } catch (error) {
 *   if (error instanceof ServeConfigError) console.error(error.code); // "strait.missing_secret"
 * }
 * ```
 */
export class ServeConfigError extends Schema.TaggedError<
  ServeConfigError,
  { readonly brand: unique symbol }
>()("ServeConfigError", {
  code: Schema.Literals([
    "strait.invalid_config",
    "strait.missing_secret",
    "strait.missing_api_url",
    "strait.duplicate_job",
    "strait.invalid_code_version",
    "strait.invalid_workflow",
    "strait.duplicate_workflow",
    "strait.unreadable_environment",
  ]),
  message: Schema.String,
}) {}
