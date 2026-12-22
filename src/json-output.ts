/**
 * The JSON of what a job or a tool returned, by one rule for the worker and `serve()`.
 *
 * @module
 */
import { Predicate, Result } from "effect";

/** Why a value has no JSON, and where in it. */
export interface NotJson {
  readonly place: string;
  readonly reason: string;
}

const NAME = /^[A-Za-z_$][\w$]*$/u;

const inside = (place: string, key: string | number): string => {
  if (typeof key === "number") {
    return `${place}[${key}]`;
  }
  return NAME.test(key) ? `${place}.${key}` : `${place}["${key}"]`;
};

class Refused {
  readonly why: NotJson;
  constructor(place: string, reason: string) {
    this.why = { place, reason };
  }
}

const refuse = (place: string, reason: string): never => {
  throw new Refused(place, reason);
};

/** Objects that `JSON.stringify` empties or takes apart without a word. */
const lossy = (value: object): string | undefined => {
  if (value instanceof Map || value instanceof WeakMap) {
    return "a Map is not JSON; use Object.fromEntries(map)";
  }
  if (value instanceof Set || value instanceof WeakSet) {
    return "a Set is not JSON; use [...set]";
  }
  if (value instanceof Promise) {
    return "a Promise is not JSON; await it first";
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return "binary data is not JSON; encode it as a string first";
  }
};

const unboxed = (value: unknown): unknown =>
  value instanceof Number ||
  value instanceof String ||
  value instanceof Boolean ||
  value instanceof BigInt
    ? value.valueOf()
    : value;

const walk = (
  given: unknown,
  key: string,
  place: string,
  above: Set<object>
): unknown => {
  let value = given;
  if (
    (Predicate.isObjectKeyword(value) || typeof value === "bigint") &&
    typeof (value as { toJSON?: unknown }).toJSON === "function"
  ) {
    try {
      value = (value as { toJSON: (key: string) => unknown }).toJSON(key);
    } catch (error) {
      return refuse(place, `its toJSON threw: ${String(error)}`);
    }
  }
  value = unboxed(value);
  switch (typeof value) {
    case "bigint":
      return refuse(
        place,
        "a BigInt is not JSON; turn it into a string or a number first"
      );
    case "number":
      if (!Number.isFinite(value)) {
        return refuse(place, `${value} is not JSON`);
      }
      return value;
    case "undefined":
    case "function":
    case "symbol":
      return;
    default:
      break;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (above.has(value)) {
    return refuse(place, "it holds a reference to itself (a cycle)");
  }
  const reason = lossy(value);
  if (reason !== undefined) {
    return refuse(place, reason);
  }
  above.add(value);
  const out = Array.isArray(value)
    ? Array.from(
        value,
        (item, index) =>
          walk(item, String(index), inside(place, index), above) ?? null
      )
    : Object.fromEntries(
        Object.entries(value).flatMap(([name, field]) => {
          const json = walk(field, name, inside(place, name), above);
          return json === undefined ? [] : [[name, json] as const];
        })
      );
  above.delete(value);
  return out;
};

/**
 * What `JSON.stringify` makes of a value, as a plain value: a `Date` is its ISO string, `toJSON` is called, and a field
 * that is `undefined` is left out. A value that would be lost is refused with its place: a BigInt, a cycle, NaN,
 * Infinity, a Map, a Set, a Promise and binary data. `undefined` is a value with no JSON at all, as `undefined` is.
 */
export const jsonOutput = (
  value: unknown,
  name = "output"
): Result.Result<unknown, NotJson> => {
  try {
    const json = walk(value, "", name, new Set());
    return json === undefined && value !== undefined
      ? Result.fail({
          place: name,
          reason: `a ${typeof value} has no JSON`,
        })
      : Result.succeed(json);
  } catch (error) {
    return Result.fail(
      error instanceof Refused
        ? error.why
        : { place: name, reason: `it cannot be read: ${String(error)}` }
    );
  }
};

/** What went wrong and what to return, for the error `strait.not_json`. */
export const notJsonText = (what: string, { place, reason }: NotJson): string =>
  `The output of the ${what} is not JSON at ${place}: ${reason}. Fix: return plain objects, arrays, strings, finite numbers, booleans or null`;
