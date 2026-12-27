/**
 * The errors of the Promise entry, by their shape. Each one is the same class the Effect entry exports, so
 * `instanceof` works across both, but its type here names no Effect type.
 *
 * @module
 */
import { StraitError as StraitErrorClass } from "./client/errors";
import { ServeConfigError as ServeConfigErrorClass } from "./serve/errors";
import type { TriggerManyItem } from "./trigger/types";
import type { SignatureRefusalReason } from "./verify";
import { SignatureRefusal as SignatureRefusalClass } from "./verify";

/** A class of errors, by its shape: `new` makes one and `instanceof` tells one. */
interface ErrorClass<Fields, E> {
  readonly prototype: E;
  new (fields: Fields): E;
}

/** The fields of a {@link StraitError}. */
interface StraitErrorFields {
  readonly code: string;
  readonly details?: readonly string[] | undefined;
  readonly field?: string | undefined;
  readonly items?: readonly TriggerManyItem[] | undefined;
  readonly message: string;
  readonly requestId?: string | undefined;
  readonly retryAfterMs?: number | undefined;
  readonly status?: number | undefined;
}

/**
 * Every error of the client, of a job's run context and of pipelines.
 *
 * - `code`: stable: a `strait.*` code of the SDK, or the code of the server.
 * - `message`: what was wrong and how to fix it, with a link to the page of the code.
 * - `status`: the HTTP status, when the server answered.
 * - `field`: the field that was wrong, when one was.
 * - `requestId`: the id of the request on the server, for support.
 * - `details`: more messages of the server, such as one per field.
 * - `retryAfterMs`: how long the server asked to wait, when it did.
 * - `items`: what became of each input, in order, when `triggerMany` did not get every one through.
 * - `cause`: the error of the network, when the request got no whole answer.
 *
 * @example
 * ```ts
 * import { createClient, StraitError } from "@strait/ts";
 *
 * const client = createClient();
 * try {
 *   await client.runs.list();
 * } catch (error) {
 *   if (error instanceof StraitError && error.code === "authentication_required") {
 *     // set a valid API key
 *   }
 * }
 * ```
 */
export interface StraitError extends Error, Omit<StraitErrorFields, "message"> {
  readonly _tag: "StraitError";
}

/**
 * The class of {@link StraitError}, for `instanceof`.
 *
 * @example
 * ```ts
 * import { StraitError } from "@strait/ts";
 *
 * const isStrait = (error: unknown) => error instanceof StraitError;
 * ```
 */
export const StraitError: ErrorClass<StraitErrorFields, StraitError> =
  StraitErrorClass;

/**
 * A request whose signature did not verify. `reason` says which check failed, `code` is stable and
 * `message` says the fix.
 *
 * @example
 * ```ts
 * import { SignatureRefusal, verifyRequest } from "@strait/ts/serve";
 *
 * const verified = await verifyRequest(request, secret).catch((error) =>
 *   error instanceof SignatureRefusal ? undefined : Promise.reject(error)
 * );
 * ```
 */
export interface SignatureRefusal extends Error {
  readonly _tag: "SignatureRefusal";
  readonly code: string;
  readonly reason: SignatureRefusalReason;
}

/**
 * The class of {@link SignatureRefusal}, for `instanceof`.
 *
 * @example
 * ```ts
 * import { SignatureRefusal } from "@strait/ts/serve";
 *
 * const refused = (error: unknown) => error instanceof SignatureRefusal;
 * ```
 */
export const SignatureRefusal: ErrorClass<
  {
    readonly reason: SignatureRefusalReason;
    readonly code: string;
    readonly message: string;
  },
  SignatureRefusal
> = SignatureRefusalClass;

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
export interface ServeConfigError extends Error {
  readonly _tag: "ServeConfigError";
  readonly code:
    | "strait.invalid_config"
    | "strait.missing_secret"
    | "strait.missing_api_url"
    | "strait.duplicate_job"
    | "strait.invalid_code_version"
    | "strait.invalid_workflow"
    | "strait.duplicate_workflow"
    | "strait.unreadable_environment";
}

/**
 * The class of {@link ServeConfigError}, for `instanceof`.
 *
 * @example
 * ```ts
 * import { ServeConfigError } from "@strait/ts/serve";
 *
 * const misconfigured = (error: unknown) => error instanceof ServeConfigError;
 * ```
 */
export const ServeConfigError: ErrorClass<
  {
    readonly code: ServeConfigError["code"];
    readonly message: string;
  },
  ServeConfigError
> = ServeConfigErrorClass;
