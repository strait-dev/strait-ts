import { Schema } from "effect";

/**
 * Why a branch cannot go on, for a reason of the client and not of customer code: the call has its outcome already
 * (`ended`), the budget is used up or a pause was asked for (`halt`), every branch is blocked (`suspend`), or another
 * branch decided the group of this one (`aborted`). It never reaches customer code: the Effect API turns it into the
 * interruption of the branch, and the Promise API leaves the promise of the step pending.
 *
 * @internal
 */
export class Control extends Schema.TaggedError<
  Control,
  { readonly brand: unique symbol }
>()("StraitControl", {
  kind: Schema.Literals(["ended", "halt", "suspend", "aborted"]),
}) {}

/** @internal */
export const ended = new Control({ kind: "ended" });
/** @internal */
export const halt = new Control({ kind: "halt" });
/** @internal */
export const suspend = new Control({ kind: "suspend" });
/** @internal */
export const aborted = new Control({ kind: "aborted" });

/** Whether a failure is a control signal of the core. @internal */
export const isControl: (error: unknown) => error is Control =
  Schema.is(Control);
