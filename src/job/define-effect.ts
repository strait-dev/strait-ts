/**
 * `defineJob` of `@strait/ts/effect`: a job whose handler is an Effect. The job is the same kind of job as one of
 * `@strait/ts`.
 *
 * @module
 */
import { Effect } from "effect";
import type { StraitError } from "../client/errors";
import type {
  AnySchema,
  Handled,
  InstanceOf,
  Readable,
  Sent,
} from "../definition/carried";
import type {
  Checked,
  CodeResult,
  Declared,
  JsonType,
  OutputType,
  Returned,
} from "../definition/output";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import type { UndeclaredError } from "../workflow/authoring/effect-types";
import type { EffectRunContext } from "./context";
import { HandlerFailed, makeJob } from "./job";
import { serveCall } from "./serve-call";
import type { Job, JobDefinition } from "./types";

/** What the SDK itself fails with: a job need not declare it. */
type SdkError = StraitError | UndeclaredError;

/**
 * Defines a job whose handler is an Effect, with the run context of the attempt. It is `defineJob` of
 * `@strait/ts/effect`; the job is the same kind of job as one of `@strait/ts`. Its `slug` is its slug in Strait.
 *
 * The handler fails with the errors of `errors` and those of the SDK. Any other failure does not compile: declare it
 * with `defineError`, catch it, or end with `Effect.orDie` when nobody can handle it.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts/effect";
 *
 * export const chargeOrder = defineJob(
 *   { slug: "charge-order", input: Schema.Struct({ orderId: Schema.String }) },
 *   (input, ctx) => ctx.log.info(`charging ${input.orderId}`),
 * );
 * ```
 */
export const defineEffectJob = <
  const Slug extends string,
  In extends AnySchema,
  R extends CodeResult,
  E,
  Out extends AnySchema | undefined = undefined,
  const Errors extends readonly AnyDeclaredError[] = readonly [],
>(
  definition: JobDefinition<Slug, In, Out, Errors> & {
    readonly output?: Out & Readable<Out>;
  },
  handler: (
    input: Handled<In>,
    ctx: EffectRunContext<Sent<In>>
  ) => Effect.Effect<
    Checked<R, Returned<Out>>,
    Declared<E, InstanceOf<Errors> | SdkError>
  >
): Job<
  Slug,
  Sent<In>,
  OutputType<R, Out>,
  Errors,
  JsonType<R, Out>,
  "always"
> =>
  makeJob(
    definition,
    (input, ctx) =>
      handler(input as Handled<In>, ctx).pipe(
        Effect.mapError((cause) => new HandlerFailed({ cause }))
      ),
    serveCall
  );
