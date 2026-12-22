/**
 * What a thrown value says, for a person: its message, code and stack, whatever was thrown. A value that is no
 * `Error` is written out, and the error of a schema says where the value was wrong and never the value.
 *
 * @module
 */
import { Formatter, Predicate } from "effect";
import { isThrown } from "../workflow/thrown";

/** What the SDK reads of a thrown value. */
export interface ThrownText {
  readonly code: string | undefined;
  readonly message: string;
  /** The frames of the stack, without the message; empty when there is none. */
  readonly stack: string;
}

const LONGEST_VALUE = 2000;
const MOST_CAUSES = 3;
const MOST_FIELDS = 10;

const field = (value: unknown, name: string): unknown => {
  try {
    return Predicate.isObjectKeyword(value)
      ? Reflect.get(value, name)
      : undefined;
  } catch {
    // A getter of the customer that throws.
  }
};

const textField = (value: unknown, name: string): string | undefined => {
  const found = field(value, name);
  return typeof found === "string" && found !== "" ? found : undefined;
};

/** A thrown value that is no `Error`, as text: a string as it is, a response by its status, the rest as JSON. */
export const thrownText = (thrown: unknown): string => {
  if (typeof thrown === "string") {
    return thrown;
  }
  if (typeof Response !== "undefined" && thrown instanceof Response) {
    return `a Response with status ${thrown.status}`;
  }
  let text: string;
  try {
    text = Formatter.format(thrown);
  } catch {
    text = `a value of type ${typeof thrown} that cannot be read`;
  }
  return text.length > LONGEST_VALUE
    ? `${text.slice(0, LONGEST_VALUE)}...`
    : text;
};

// What a failure of the core was made from. Not a field of it: a failure goes on the wire, and what was thrown does not.
const origins = new WeakMap<object, unknown>();

/** Keeps what the customer threw next to the failure the SDK made from it, for its stack. @internal */
export const keepThrown = <F extends object>(
  failure: F,
  thrown: unknown
): F => {
  if (failure !== thrown) {
    origins.set(failure, thrown);
  }
  return failure;
};

const FRAME = /^\s+at .+/u;

/** The frames of a stack. The message before them is left out, also when it has lines that look like frames. */
const framesOf = (error: unknown, message: string): string => {
  const stack = textField(error, "stack") ?? "";
  const at = message === "" ? -1 : stack.indexOf(message);
  return (at === -1 ? stack : stack.slice(at + message.length))
    .split("\n")
    .filter((line) => FRAME.test(line))
    .join("\n");
};

const SCHEMA_PROSE =
  /^(?<what>[\s\S]*?does not (?:fit|match) (?:its|the) (?:[\w-]+ )*schema(?: of the \w+ "[^"]*")?)/u;
const SCHEMA_PATH = /at (?<path>(?:\["?[^\]\n]*\])+)/gu;

const issuePath = (issue: unknown): string => {
  const path = field(issue, "path");
  const parts = Array.isArray(path) ? path : [];
  const text = parts
    .map((part) => String(field(part, "key") ?? part))
    .join(".");
  const code = textField(issue, "code");
  return `${text || "(root)"}${code === undefined ? "" : ` (${code})`}`;
};

/** What the error of a schema says without the value it refused, or nothing when it is no such error. */
const schemaText = (error: unknown): string | undefined => {
  const at = (paths: readonly string[]): string =>
    paths.length === 0 ? "" : ` at ${paths.slice(0, MOST_FIELDS).join(", ")}`;
  const message = textField(error, "message") ?? "";
  const issues = field(error, "issues");
  if (Array.isArray(issues)) {
    return `A value does not match its schema${at(issues.map(issuePath))}`;
  }
  const tag = textField(error, "_tag");
  if (tag === "SchemaError") {
    const paths = [...message.matchAll(SCHEMA_PATH)].map(
      (match) => match.groups?.path ?? ""
    );
    return `A value does not match its schema${at(paths)}`;
  }
  if (tag === "StraitError" || tag === "WorkflowFailure") {
    const what = SCHEMA_PROSE.exec(message)?.groups?.what;
    const name = field(error, "field") ?? field(field(error, "data"), "field");
    return what === undefined
      ? undefined
      : `${what}${at(typeof name === "string" ? [name] : [])}`;
  }
};

/**
 * Where a value did not match a schema, from the error of the schema: ` at total, items.2.id`, or nothing when the
 * error does not say. Never the value.
 */
export const schemaPaths = (error: unknown): string => {
  const text = schemaText(error) ?? "";
  const at = text.lastIndexOf(" at ");
  return at === -1 ? "" : text.slice(at);
};

const CODE = /^[A-Za-z][\w.:-]{0,127}$/u;

const codeOf = (error: unknown): string | undefined =>
  [textField(error, "type"), textField(error, "code")].find(
    (code) => code !== undefined && CODE.test(code)
  );

/** Whether a value is an error: one of this realm, one of another, or a tagged failure of the SDK. */
const isErrorLike = (value: unknown): boolean =>
  value instanceof Error ||
  textField(value, "_tag") !== undefined ||
  (textField(value, "stack") !== undefined &&
    typeof field(value, "message") === "string");

const messageOf = (error: unknown): string => {
  if (!isErrorLike(error)) {
    return thrownText(error);
  }
  const message = textField(error, "message");
  if (message !== undefined) {
    return message;
  }
  const name = textField(error, "name") ?? "Error";
  const errors = field(error, "errors");
  return Array.isArray(errors) && errors.length > 0
    ? `${name}: ${errors.slice(0, MOST_CAUSES).map(messageOf).join("; ")}`
    : name;
};

const single = (error: unknown): ThrownText => ({
  code: codeOf(error),
  message: schemaText(error) ?? messageOf(error),
  stack: framesOf(error, textField(error, "message") ?? ""),
});

/** The failures the SDK makes: their frames are inside the SDK and say nothing about the code of the customer. */
const SDK_FAILURES: ReadonlySet<string> = new Set([
  "CallFailed",
  "WorkflowFailure",
]);

/** What a thrown value or a failure of the core says, with the errors that caused it below its stack. */
export const readThrown = (given: unknown): ThrownText => {
  const failure = isThrown(given) ? given.thrown : given;
  const known = Predicate.isObject(failure) && origins.has(failure);
  const thrown = known ? origins.get(failure) : failure;
  const first = single(thrown);
  if (!known && SDK_FAILURES.has(textField(failure, "_tag") ?? "")) {
    return { ...first, stack: "" };
  }
  const lines = [first.stack];
  let cause = field(thrown, "cause");
  for (
    let depth = 0;
    cause !== undefined && cause !== null && depth < MOST_CAUSES;
    depth += 1
  ) {
    const { message, stack } = single(cause);
    lines.push(`  caused by: ${message}`, stack);
    cause = field(cause, "cause");
  }
  return {
    // The type of a declared error is on the failure, not always on what was thrown.
    code: codeOf(failure) ?? first.code,
    message: first.message,
    stack: lines.filter((line) => line !== "").join("\n"),
  };
};
