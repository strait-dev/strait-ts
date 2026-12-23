import { Effect, Result, Schema } from "effect";
import { utf8Length } from "./key";
import { Limits } from "./limits";

/**
 * A JSON value as the protocol carries it.
 *
 * @internal
 */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

const isLoneSurrogate = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd8_00 && unit <= 0xdb_ff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc_00 && next <= 0xdf_ff)) {
        return true;
      }
      i += 1;
    } else if (unit >= 0xdc_00 && unit <= 0xdf_ff) {
      return true;
    }
  }
  return false;
};

const refusedObject = (value: object): string | undefined => {
  if (value instanceof Map || value instanceof WeakMap) {
    return "a Map";
  }
  if (value instanceof Set || value instanceof WeakSet) {
    return "a Set";
  }
  if (value instanceof Promise) {
    return "a Promise; await it first";
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return "binary data; encode it as a string first";
  }
};

class NotJson {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

const walk = (
  value: unknown,
  key: string,
  depth: number,
  ancestors: Set<object>
): Json | undefined => {
  let current = value;
  if (
    current !== null &&
    typeof current === "object" &&
    "toJSON" in current &&
    typeof (current as { toJSON: unknown }).toJSON === "function"
  ) {
    current = (current as { toJSON: (key: string) => unknown }).toJSON(key);
  }
  switch (typeof current) {
    case "undefined":
      return;
    case "boolean":
      return current;
    case "string":
      if (isLoneSurrogate(current)) {
        throw new NotJson(
          "a string holds a lone surrogate, which is not valid Unicode"
        );
      }
      return current;
    case "number":
      if (!Number.isFinite(current)) {
        throw new NotJson(`the number ${current} is not JSON`);
      }
      return current;
    case "bigint":
      throw new NotJson(
        "a BigInt is not JSON; turn it into a string or a number first"
      );
    case "symbol":
      throw new NotJson("a symbol is not JSON");
    case "function":
      throw new NotJson("a function is not JSON");
    default:
      break;
  }
  if (current === null) {
    return null;
  }
  const object = current as object;
  if (depth >= Limits.jsonDepth) {
    throw new NotJson(`the value nests deeper than ${Limits.jsonDepth}`);
  }
  if (ancestors.has(object)) {
    throw new NotJson("the value holds a reference to itself (a cycle)");
  }
  const refused = refusedObject(object);
  if (refused !== undefined) {
    throw new NotJson(`the value holds ${refused}, which is not JSON`);
  }
  ancestors.add(object);
  try {
    if (Array.isArray(object)) {
      return object.map(
        (item, index) => walk(item, String(index), depth + 1, ancestors) ?? null
      );
    }
    const fields: [string, Json][] = [];
    for (const [name, field] of Object.entries(object)) {
      const json = walk(field, name, depth + 1, ancestors);
      if (json !== undefined) {
        fields.push([name, json]);
      }
    }
    // Not `out[name] = json`: a field with the name `__proto__` would become the prototype.
    return Object.fromEntries(fields);
  } finally {
    ancestors.delete(object);
  }
};

/**
 * Turns what customer code gave into the JSON value Strait saves, by the rules of `JSON.stringify` and no looser:
 * `toJSON` is called (a `Date` becomes its ISO string), an `undefined` field is left out and an `undefined` item is
 * `null`. A value that would lose data or is not JSON is refused with the reason: a BigInt, a symbol, a function, a
 * number that is not finite, a cycle, a Map, a Set, a Promise, binary data, a lone surrogate, or nesting deeper than
 * 100. `undefined` at the top is no value.
 *
 * @internal
 */
export const toJson = (
  value: unknown
): Result.Result<Json | undefined, string> => {
  try {
    return Result.succeed(walk(value, "", 0, new Set()));
  } catch (error) {
    if (error instanceof NotJson) {
      return Result.fail(error.message);
    }
    const reason = error instanceof Error ? error.message : String(error);
    return Result.fail(`toJSON threw: ${reason}`);
  }
};

const JsonText = Schema.fromJsonString(Schema.Unknown);
const encodeText = Schema.encodeUnknownEffect(JsonText);
const decodeText = Schema.decodeUnknownEffect(JsonText);

/** The text of a value that is JSON already, such as one {@link toJson} made. It cannot fail. @internal */
export const jsonText = (value: unknown): Effect.Effect<string> =>
  encodeText(value).pipe(Effect.orDie);

/** Parses JSON text. @internal */
export const parseJson = (
  text: string
): Effect.Effect<unknown, Schema.SchemaError> => decodeText(text);

/** The size of a JSON value as text, in bytes of UTF-8. @internal */
export const jsonSize = (text: string): number => utf8Length(text);
