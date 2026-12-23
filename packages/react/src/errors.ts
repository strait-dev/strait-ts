import { StraitError } from "@strait/ts";

// Built into this package, so an error of a hook reads as one of the client.
import { fixMessage } from "../../../src/client/error-codes";
import { causeWithout, networkReason } from "../../../src/client/network-error";

type Extra = {
  readonly cause?: unknown;
  readonly field?: string;
  readonly status?: number;
};

/** An error of a hook, with the fix and the link of its code, as the client writes them. */
export const hookError = (
  code: string,
  what: string,
  { cause, field, status }: Extra = {}
): StraitError => {
  const error = new StraitError({
    code,
    message: fixMessage(code, what),
    ...(field === undefined ? {} : { field }),
    ...(status === undefined ? {} : { status }),
  });
  if (cause !== undefined) {
    Object.defineProperty(error, "cause", {
      configurable: true,
      enumerable: false,
      value: cause,
      writable: true,
    });
  }
  return error;
};

const isStraitError = (error: unknown): error is StraitError =>
  error instanceof StraitError ||
  // The app may hold two copies of `@strait/ts`.
  (error instanceof Error && "_tag" in error && error._tag === "StraitError");

/** What a call of the client rejected with. A client of the app's own may reject with anything. */
export const asStraitError = (error: unknown): StraitError =>
  isStraitError(error)
    ? error
    : hookError("strait.transport", `A call failed: ${String(error)}`, {
        cause: error,
      });

/** Why a stream could not be read, or what else failed. The text of the browser stays in `cause`, without the headers that were sent. */
export const streamError = (
  error: unknown,
  headers: Readonly<Record<string, string>> | undefined,
  what = "The stream could not be read"
): StraitError =>
  isStraitError(error)
    ? error
    : hookError("strait.transport", `${what}: ${networkReason(error)}`, {
        cause: causeWithout(error, Object.values(headers ?? {})),
      });

/** A call for TanStack Query that rejects with a {@link StraitError} only. */
export const calling = <A>(call: () => Promise<A>): Promise<A> =>
  call().catch((error: unknown) => Promise.reject(asStraitError(error)));
