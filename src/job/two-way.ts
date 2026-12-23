/**
 * The output of a job or a workflow as it is sent, by one rule: a reader checks it again with the same schema, so what
 * is sent is JSON the schema takes. An Effect Schema and a Zod schema with a `z.codec` encode the value of the code; any
 * other schema checks its JSON, and gives what is sent.
 *
 * @module
 */
import { Effect, Equal, Predicate, Result, Schema } from "effect";
import type { StandardIssue } from "../standard-schema";
import { toJson } from "../workflow/protocol/json";
import type { SchemaInput } from "./schema";

type Issues = readonly StandardIssue[];

/** What checks a value with a schema, for the rule here. */
export type Decode = (
  value: unknown
) => Effect.Effect<Result.Result<unknown, Issues>>;

const field = (value: unknown, name: string): unknown =>
  Predicate.isObjectKeyword(value) ? Reflect.get(value, name) : undefined;

/** The definition of a Zod 4 schema, which holds the schemas it is made of. */
const definitionOf = (schema: unknown): object | undefined => {
  const def = field(field(schema, "_zod"), "def");
  return Predicate.isObjectKeyword(def) ? def : undefined;
};

const PARTS = [
  "element",
  "in",
  "innerType",
  "items",
  "keyType",
  "left",
  "options",
  "out",
  "rest",
  "right",
  "shape",
  "valueType",
] as const;

/** The schemas that a Zod schema is made of. */
const partsOf = (def: object): readonly unknown[] => {
  const parts: unknown[] = PARTS.flatMap((name) => {
    const part = field(def, name);
    if (Array.isArray(part)) {
      return part;
    }
    return name === "shape" && Predicate.isObject(part)
      ? Object.values(part)
      : [part];
  });
  const getter = field(def, "getter");
  return typeof getter === "function" ? [...parts, getter()] : parts;
};

const codecs = new WeakMap<object, boolean>();

/** Whether a schema is a Zod schema with a `z.codec` in it, which goes back from what the code has to JSON. */
export const hasCodec = (schema: unknown): boolean => {
  if (
    !Predicate.isObjectKeyword(schema) ||
    definitionOf(schema) === undefined
  ) {
    return false;
  }
  const known = codecs.get(schema);
  if (known !== undefined) {
    return known;
  }
  const seen = new Set<unknown>();
  const open: unknown[] = [schema];
  let found = false;
  while (open.length > 0 && !found) {
    const next = open.pop();
    const def = definitionOf(next);
    if (def !== undefined && !seen.has(next)) {
      seen.add(next);
      found = typeof field(def, "reverseTransform") === "function";
      open.push(...partsOf(def));
    }
  }
  codecs.set(schema, found);
  return found;
};

const issueOf = (issue: unknown): StandardIssue => {
  const path = field(issue, "path");
  const message = field(issue, "message") ?? field(issue, "code");
  return {
    message: typeof message === "string" ? message : "the value is not valid",
    ...(Array.isArray(path) ? { path } : {}),
  };
};

/** What Zod runs: a value with the issues found so far, in the direction asked for. */
type ZodRun = (
  payload: { value: unknown; issues: unknown[] },
  context: { readonly async: true; readonly direction: "backward" }
) => unknown;

/** What Zod gives for a value it encoded: the value, or its issues. */
const readEncoded = (done: unknown): Result.Result<unknown, Issues> => {
  // `safeEncodeAsync` puts the issues in an error; a run has them next to the value.
  const issues = field(field(done, "error"), "issues") ?? field(done, "issues");
  return Array.isArray(issues) && issues.length > 0
    ? Result.fail(issues.map(issueOf))
    : Result.succeed(
        field(done, Predicate.hasProperty(done, "data") ? "data" : "value")
      );
};

const runBackward = (schema: unknown, value: unknown): unknown => {
  const encode = field(schema, "safeEncodeAsync");
  if (typeof encode === "function") {
    return encode.call(schema, value);
  }
  // `zod/mini` has no methods on its schemas.
  const run = field(field(schema, "_zod"), "run") as ZodRun;
  return run({ value, issues: [] }, { async: true, direction: "backward" });
};

/**
 * The JSON side of a value of a Zod schema with a `z.codec`. A `transform` next to the codec goes one way only, so Zod
 * throws: that is an issue which says so.
 */
export const encodeCodec = (
  schema: unknown,
  value: unknown
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(() => runBackward(schema, value)),
    catch: (error) => (error instanceof Error ? error.message : String(error)),
  }).pipe(
    Effect.map(readEncoded),
    Effect.catch((why) =>
      Effect.succeed(
        Result.fail([
          {
            message: `the value cannot be encoded: ${why}. Use z.codec in place of each transform`,
          },
        ])
      )
    )
  );

/** The issue of an output schema whose reader cannot check the output again. */
const oneWay = (why: string): Result.Result<never, Issues> =>
  Result.fail([
    {
      message: `the schema cannot check its own output again, and a reader of the run does: ${why}. Give the output a schema that goes both ways, such as z.codec or an Effect Schema`,
    },
  ]);

const textOf = (issues: Issues): string =>
  issues.map((issue) => issue.message).join("; ");

/**
 * Whether a reader who checks the JSON that is sent gets it: the schema must take it. With `same`, it must also give
 * the same JSON again.
 */
const readAgain = (
  decode: Decode,
  sent: unknown,
  same: boolean
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Effect.gen(function* () {
    const again = yield* decode(sent);
    if (Result.isFailure(again)) {
      return oneWay(textOf(again.failure));
    }
    if (!same) {
      return Result.succeed(sent);
    }
    const json = toJson(again.success);
    return Result.isSuccess(json) && Equal.equals(json.success, sent)
      ? Result.succeed(sent)
      : oneWay("it gives another value the second time");
  });

/** The JSON of the encoded value of an Effect Schema or a `z.codec`, once the schema takes it again. */
const encodedToSend = (
  encoded: Effect.Effect<Result.Result<unknown, Issues>>,
  decode: Decode
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Effect.gen(function* () {
    const done = yield* encoded;
    if (Result.isFailure(done)) {
      return done;
    }
    const json = toJson(done.success);
    return Result.isFailure(json) || json.success === undefined
      ? done
      : yield* readAgain(decode, json.success, false);
  });

/** The JSON of what a schema that only checks gives for the JSON of the value, once the schema takes it again. */
const checkedToSend = (
  value: unknown,
  decode: Decode
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Effect.gen(function* () {
    const json = toJson(value);
    if (Result.isFailure(json)) {
      return yield* decode(value);
    }
    const checked = yield* decode(json.success);
    if (Result.isFailure(checked)) {
      const asIs = yield* decode(value);
      return Result.isSuccess(asIs) ? oneWay(textOf(checked.failure)) : checked;
    }
    const sent = toJson(checked.success);
    return Result.isFailure(sent) || sent.success === undefined
      ? checked
      : yield* readAgain(decode, sent.success, true);
  });

/**
 * What is sent for the value the code returned. `encode` is the encoder of an Effect Schema. A value that JSON cannot
 * hold is given as it is: the rules of strict JSON name the place.
 */
export const outputToSend = (
  schema: SchemaInput<unknown>,
  value: unknown,
  encode: Decode,
  decode: Decode
): Effect.Effect<Result.Result<unknown, Issues>> => {
  if (Schema.isSchema(schema)) {
    return encodedToSend(encode(value), decode);
  }
  return hasCodec(schema)
    ? encodedToSend(encodeCodec(schema, value), decode)
    : checkedToSend(value, decode);
};
