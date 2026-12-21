import { describe, expect, test } from "bun:test";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import { valibotSchema } from "../src/schema-adapters/valibot";

/**
 * Mock Valibot-style schema. Valibot ≥1.0 implements Standard Schema
 * v1, so we mock at that boundary rather than pulling in the real lib.
 */
const mockValibotObject = (): StandardSchemaV1<
  { sku: string },
  { sku: string }
> => ({
  "~standard": {
    version: 1,
    vendor: "valibot",
    validate(value) {
      if (
        typeof value !== "object" ||
        value === null ||
        typeof (value as Record<string, unknown>).sku !== "string"
      ) {
        return {
          issues: [{ message: "Expected { sku: string }", path: ["sku"] }],
        };
      }
      return { value: value as { sku: string } };
    },
  },
});

describe("valibotSchema adapter", () => {
  test("kind is 'valibot' (overrides standardSchema kind)", () => {
    const adapter = valibotSchema(mockValibotObject());
    expect(adapter.kind).toBe("valibot");
  });

  test("parses valid input", async () => {
    const adapter = valibotSchema(mockValibotObject());
    const result = await adapter.parse({ sku: "VLBT-1" });
    expect(result).toEqual({ sku: "VLBT-1" });
  });

  test("throws StandardSchemaValidationError on invalid input", () => {
    const adapter = valibotSchema(mockValibotObject());
    return expect(adapter.parse({ sku: 0 })).rejects.toThrow();
  });
});
