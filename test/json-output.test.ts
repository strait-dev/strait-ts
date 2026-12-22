import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import { jsonOutput } from "../src/json-output";

const jsonOf = (value: unknown) => {
  const result = jsonOutput(value);
  return Result.isSuccess(result) ? result.success : result.failure;
};

class Money {
  readonly cents = 5;
  toJSON() {
    return { cents: this.cents, at: new Date(0) };
  }
}

describe("an output is what JSON.stringify makes of it", () => {
  const values: Readonly<Record<string, unknown>> = {
    "a date": new Date(0),
    "an invalid date": [new Date(Number.NaN)],
    "undefined fields": { a: undefined, b: 1, c: () => 1, d: Symbol("d") },
    "undefined in a list": [undefined, () => 1, 1],
    "a hole in a list": new Array(2),
    toJSON: { total: new Money() },
    // biome-ignore lint/style/useConsistentBuiltinInstantiation: a boxed value is what the test needs
    "boxed values": [Object(1), Object("a"), Object(false)],
    "a class": Object.assign(new Money(), { toJSON: undefined }),
    "a key __proto__": JSON.parse('{"__proto__":{"a":1}}'),
    "one object twice": (() => {
      const shared = { a: 1 };
      return [shared, shared];
    })(),
    "-0, null and text": [-0, null, "\ud800", ""],
  };
  for (const [what, value] of Object.entries(values)) {
    test(what, () => {
      expect(JSON.stringify(jsonOf(value))).toBe(JSON.stringify(value));
    });
  }
  test("undefined has no JSON and is no error", () => {
    expect(jsonOf(undefined)).toBeUndefined();
  });
});

describe("what would be lost is refused with its place", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = [cycle];
  const deep = Array.from({ length: 1e5 }).reduce<unknown>((a) => [a], 1);
  const values: readonly (readonly [string, unknown, string, string])[] = [
    ["a BigInt", { items: [{ total: 1n }] }, "output.items[0].total", "BigInt"],
    ["NaN", { "a b": Number.NaN }, 'output["a b"]', "NaN"],
    ["Infinity", [Number.NEGATIVE_INFINITY], "output[0]", "-Infinity"],
    ["a cycle", cycle, "output.self[0]", "cycle"],
    ["a Map", { m: new Map() }, "output.m", "Map"],
    ["a Set", new Set(), "output", "Set"],
    ["a promise", [Promise.resolve(1)], "output[0]", "await"],
    ["bytes", { b: new Uint8Array(1) }, "output.b", "binary"],
    ["a function", () => 1, "output", "function"],
    [
      "a toJSON that throws",
      {
        t: {
          toJSON() {
            throw new Error("no");
          },
        },
      },
      "output.t",
      "no",
    ],
    ["what is too deep", deep, "output", "cannot be read"],
  ];
  for (const [what, value, place, reason] of values) {
    test(what, () => {
      expect(jsonOf(value)).toEqual({
        place,
        reason: expect.stringContaining(reason),
      });
    });
  }
});
