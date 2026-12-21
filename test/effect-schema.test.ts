import { describe, expect, test } from "bun:test";
import { Schema } from "effect";

import { effectSchema } from "../src/schema-adapters/effect";

describe("effectSchema adapter", () => {
  const schema = Schema.Struct({
    sku: Schema.String,
    quantity: Schema.Number,
  });

  test("kind is 'effect'", () => {
    const adapter = effectSchema(schema);
    expect(adapter.kind).toBe("effect");
  });

  test("parses valid input", async () => {
    const adapter = effectSchema(schema);
    const result = await adapter.parse({ sku: "SKU-1", quantity: 3 });
    expect(result).toEqual({ sku: "SKU-1", quantity: 3 });
  });

  test("rejects invalid input", () => {
    const adapter = effectSchema(schema);
    return expect(adapter.parse({ sku: 1, quantity: "two" })).rejects.toThrow();
  });

  test("respects toJsonSchema override", () => {
    const adapter = effectSchema(schema, {
      toJsonSchema: () => ({ type: "object" }),
    });
    expect(adapter.toJsonSchema?.()).toEqual({ type: "object" });
  });

  test("toJsonSchema comes through Standard JSON Schema when not provided", () => {
    const adapter = effectSchema(schema);
    expect(adapter.toJsonSchema?.()).toMatchObject({
      type: "object",
      properties: { sku: { type: "string" } },
      required: ["sku", "quantity"],
    });
  });
});
