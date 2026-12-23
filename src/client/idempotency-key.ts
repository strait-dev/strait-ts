/**
 * The check of a key that makes a request safe to send again. A blank one names nothing: the server takes it as no key,
 * and a request that is sent again would start a second run.
 *
 * @module
 */
import { Predicate } from "effect";
import type { StraitError } from "./errors";
import { straitError } from "./errors";

/** The error of a key that is given and is no text with a sign in it, or `undefined`. */
export const keyProblem = (
  key: unknown,
  field: string
): StraitError | undefined =>
  key === undefined || (typeof key === "string" && key.trim() !== "")
    ? undefined
    : straitError(
        "strait.invalid_input",
        `${field} must be a text that is not blank. Leave it out to have no key of your own`,
        { field }
      );

const HEADERS = ["Idempotency-Key", "X-Idempotency-Key"] as const;
const FIELDS = ["idempotency_key", "dedupe_key"] as const;

const inBody = (body: unknown, at: string): StraitError | undefined => {
  if (!Predicate.isObject(body)) {
    return;
  }
  for (const name of FIELDS) {
    const problem = keyProblem(Reflect.get(body, name), `${at}.${name}`);
    if (problem !== undefined) {
      return problem;
    }
  }
};

/** The error of the first blank key in the headers, the body or the items of the body of a call, or `undefined`. */
export const blankKey = (
  headers: Readonly<Record<string, unknown>>,
  body: unknown
): StraitError | undefined => {
  for (const name of HEADERS) {
    const problem = keyProblem(headers[name], `headers.${name}`);
    if (problem !== undefined) {
      return problem;
    }
  }
  const items = Predicate.hasProperty(body, "items") ? body.items : undefined;
  return (
    inBody(body, "body") ??
    (Array.isArray(items) ? items : [])
      .map((item, index) => inBody(item, `body.items.${index}`))
      .find((problem) => problem !== undefined)
  );
};
