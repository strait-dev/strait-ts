import { describe, expect, test } from "bun:test";
import { type } from "arktype";
import { Effect, Result, Schema } from "effect";
import { z } from "zod";
import { StraitError } from "../../src/client/errors";
import { decodeWith, outputWith } from "../../src/job/codec";
import type { SchemaAdapter } from "../../src/job/schema";
import {
  jsonSchemaOf,
  toSchemaAdapter,
  toStandardSchema,
} from "../../src/job/schema";
import type { StandardSchemaV1 } from "../../src/standard-schema";
import { rejection } from "../client/flavors";

const TWO_ISSUES = /id: .+; lines: /u;

interface Order {
  readonly id: string;
  readonly lines: readonly { readonly count: number }[];
}

const zodOrder = z.object({
  id: z.string(),
  lines: z.array(z.object({ count: z.number() })),
});
const effectOrder = Schema.Struct({
  id: Schema.String,
  lines: Schema.Array(Schema.Struct({ count: Schema.Number })),
});

/** An adapter that takes an order, throws an `Error`, or rejects with a plain string. */
const adapter: SchemaAdapter<Order> = {
  kind: "handmade",
  parse: (input) => {
    if (input === "text") {
      return Promise.reject("not even an object");
    }
    return typeof (input as { id?: unknown }).id === "string"
      ? Promise.resolve(input as Order)
      : Promise.reject(new Error("id is missing"));
  },
  toJsonSchema: () => ({ type: "object", title: "handmade" }),
};

const good: Order = { id: "o-1", lines: [{ count: 2 }] };
const wrongCount = { id: "o-1", lines: [{ count: "two" }] };

const decode = (schema: Parameters<typeof decodeWith>[0], value: unknown) =>
  Effect.runPromise(Effect.result(decodeWith(schema, value, "input")));

const failureOf = async (
  schema: Parameters<typeof decodeWith>[0],
  value: unknown
): Promise<StraitError> => {
  const result = await decode(schema, value);
  if (Result.isSuccess(result)) {
    throw new Error("the value was accepted");
  }
  expect(result.failure).toBeInstanceOf(StraitError);
  expect(result.failure.code).toBe("strait.invalid_input");
  return result.failure;
};

describe("decodeWith", () => {
  for (const [library, schema] of [
    ["Effect Schema", effectOrder],
    ["Zod", zodOrder],
    ["ArkType", type({ id: "string", lines: [{ count: "number" }, "[]"] })],
    ["a SchemaAdapter", adapter],
  ] as const) {
    test(`${library}: gives the value it accepts and refuses the one it does not`, async () => {
      expect(
        await decode(schema as SchemaAdapter<unknown>, good)
      ).toMatchObject({ success: good });
      const error = await failureOf(schema as SchemaAdapter<unknown>, {
        lines: [],
      });
      expect(error.message).toStartWith("The input does not match its schema:");
      expect(error.message).toContain("id");
    });
  }

  test("names the field of the first issue, with its place in a list", async () => {
    const error = await failureOf(zodOrder, wrongCount);
    expect(error.field).toBe("lines.0.count");
    expect(error.message).toContain("lines.0.count: ");
  });

  test("joins every issue, and names no field when the whole value is wrong", async () => {
    const two = await failureOf(zodOrder, {});
    expect(two.field).toBe("id");
    expect(two.message).toMatch(TWO_ISSUES);
    const whole = await failureOf(zodOrder, 7);
    expect(whole.field).toBeUndefined();
  });

  test("reads a path written as segments with a key", async () => {
    const segments: StandardSchemaV1<unknown, unknown> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => ({
          issues: [{ message: "is wrong", path: [{ key: "card" }, "number"] }],
        }),
      },
    };
    expect((await failureOf(segments, {})).field).toBe("card.number");
  });

  test("a validator that throws is an invalid input, not a crash", async () => {
    const throwing: StandardSchemaV1<unknown, unknown> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => {
          throw new Error("the validator broke");
        },
      },
    };
    expect((await failureOf(throwing, {})).message).toContain(
      "the validator broke"
    );
  });

  test("an adapter that rejects with a string keeps its text", async () => {
    expect((await failureOf(adapter, "text")).message).toContain(
      "does not match its schema: not even an object"
    );
  });

  test("something that is no schema is refused with the three kinds it may be", async () => {
    const error = await failureOf({ id: "string" } as never, good);
    expect(error.message).toContain(
      "it is not an Effect Schema, a Standard Schema or a SchemaAdapter"
    );
  });
});

describe("outputWith", () => {
  const Placed = Schema.Struct({ at: Schema.DateFromString });

  test("an Effect Schema encodes the value for the wire", async () => {
    const encoded = await Effect.runPromise(
      outputWith(Placed, { at: new Date("2026-01-02T03:04:05.000Z") })
    );
    expect(encoded).toEqual({ at: "2026-01-02T03:04:05.000Z" });
  });

  test("a value the Effect Schema cannot encode is an invalid input that names the label", async () => {
    const error = (await rejection(
      Effect.runPromise(outputWith(Placed as never, { at: "today" }))
    )) as StraitError;
    expect(error.code).toBe("strait.invalid_input");
    expect(error.message).toStartWith("The output does not match its schema:");
  });

  test("another schema sends the JSON it takes, without what it does not name", async () => {
    expect(
      await Effect.runPromise(outputWith(zodOrder, { ...good, extra: 1 }))
    ).toEqual(good);
  });

  test("a schema that does not take its own output again is refused with the reason", async () => {
    const oneWay = z.object({ size: z.string().transform(Number) });
    const error = (await rejection(
      Effect.runPromise(outputWith(oneWay, { size: "3" }))
    )) as StraitError;
    expect(error.code).toBe("strait.invalid_input");
    expect(error.message).toContain("cannot check its own output again");
  });
});

describe("toStandardSchema", () => {
  test("an adapter becomes a Standard Schema that reports a rejection as an issue", async () => {
    const standard = toStandardSchema(adapter)["~standard"];
    expect(standard.vendor).toBe("handmade");
    expect(await standard.validate(good)).toEqual({ value: good });
    expect(await standard.validate({})).toEqual({
      issues: [{ message: "id is missing" }],
    });
    expect(await standard.validate("text")).toEqual({
      issues: [{ message: "not even an object" }],
    });
  });

  test("a Standard Schema is given back as it is, and an Effect Schema is turned into one", async () => {
    expect(toStandardSchema(zodOrder)).toBe(zodOrder as never);
    const standard = toStandardSchema<Order>(effectOrder)["~standard"];
    expect(await standard.validate(good)).toEqual({ value: good });
    expect((await standard.validate(wrongCount)).issues?.[0]?.path).toEqual([
      "lines",
      0,
      "count",
    ]);
  });
});

describe("toSchemaAdapter", () => {
  test("an adapter is given back as it is", () => {
    expect(toSchemaAdapter(adapter)).toBe(adapter);
  });

  for (const [kind, schema] of [
    ["effect", effectOrder],
    ["standard", zodOrder],
  ] as const) {
    test(`${kind}: parses, rejects with the field, and gives the JSON Schema`, async () => {
      const made = toSchemaAdapter<Order>(schema as never);
      expect(made.kind).toBe(kind);
      expect(await made.parse(good)).toEqual(good);
      expect(await rejection(made.parse(wrongCount))).toMatchObject({
        code: "strait.invalid_input",
        field: "lines.0.count",
      });
      expect(made.toJsonSchema?.()).toMatchObject({
        type: "object",
        required: ["id", "lines"],
      });
    });
  }
});

describe("jsonSchemaOf", () => {
  const Trimmed = z.object({ size: z.string().transform((s) => s.length) });

  test("tells the side a schema takes from the side it gives", () => {
    const both = z.object({ size: z.number().default(1) });
    expect(jsonSchemaOf(both, "input")?.required).toBeUndefined();
    expect(jsonSchemaOf(both, "output")?.required).toEqual(["size"]);
  });

  test("a type JSON Schema cannot describe gives no schema, and does not stop the registration", () => {
    expect(jsonSchemaOf(Trimmed, "input")).toMatchObject({
      properties: { size: { type: "string" } },
    });
    expect(jsonSchemaOf(Trimmed, "output")).toBeUndefined();
  });

  test("a schema with no JSON Schema of its own gives none", () => {
    const bare = (props: object): StandardSchemaV1<unknown, unknown> =>
      ({
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (value: unknown) => ({ value }),
          ...props,
        },
      }) as never;
    expect(jsonSchemaOf(bare({}), "input")).toBeUndefined();
    expect(jsonSchemaOf(bare({ jsonSchema: {} }), "input")).toBeUndefined();
    expect(
      jsonSchemaOf(bare({ jsonSchema: { input: "text" } }), "input")
    ).toBeUndefined();
    expect(jsonSchemaOf(undefined, "input")).toBeUndefined();
  });

  test("an adapter gives the JSON Schema it was written with", () => {
    expect(jsonSchemaOf(adapter, "input")).toEqual({
      type: "object",
      title: "handmade",
    });
    expect(
      jsonSchemaOf({ kind: "k", parse: () => Promise.resolve(1) }, "input")
    ).toBeUndefined();
  });
});
