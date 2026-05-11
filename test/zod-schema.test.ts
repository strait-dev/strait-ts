import { describe, expect, test } from "bun:test";

import { zodSchema } from "../src/schema-adapters/zod";

/**
 * Mock Zod-like schema. We avoid pulling in a real Zod dependency —
 * the adapter only needs `parse` (sync) and optional `toJSON`.
 */
const mockZodObject = () => ({
  parse: (input: unknown): { sku: string } => {
    if (
      typeof input !== "object" ||
      input === null ||
      typeof (input as Record<string, unknown>).sku !== "string"
    ) {
      throw new Error("Invalid: expected { sku: string }");
    }
    return input as { sku: string };
  },
  toJSON: () => ({
    type: "object",
    properties: { sku: { type: "string" } },
    required: ["sku"],
  }),
});

describe("zodSchema adapter", () => {
  test("kind is 'zod'", () => {
    const adapter = zodSchema(mockZodObject());
    expect(adapter.kind).toBe("zod");
  });

  test("parses valid input", async () => {
    const adapter = zodSchema(mockZodObject());
    const result = await adapter.parse({ sku: "ABC-123" });
    expect(result).toEqual({ sku: "ABC-123" });
  });

  test("throws on invalid input with a useful message", () => {
    const adapter = zodSchema(mockZodObject());
    return expect(adapter.parse({ sku: 42 })).rejects.toThrow(
      "Invalid: expected { sku: string }"
    );
  });

  test("exposes a JSON schema when toJSON is present", () => {
    const adapter = zodSchema(mockZodObject());
    const json = adapter.toJsonSchema?.();
    expect(json).toMatchObject({
      type: "object",
      required: ["sku"],
    });
  });

  test("omits JSON schema when toJSON is not provided", () => {
    const adapter = zodSchema({
      parse: (input: unknown) => input as string,
    });
    expect(adapter.toJsonSchema?.()).toBeUndefined();
  });
});
