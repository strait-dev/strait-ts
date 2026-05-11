import { describe, expect, test } from "bun:test";

import { customSchema } from "../src/schema-adapters/custom";

describe("customSchema adapter", () => {
  test("kind is 'custom'", () => {
    const adapter = customSchema<string>((input) => input as string);
    expect(adapter.kind).toBe("custom");
  });

  test("synchronous parse", async () => {
    const adapter = customSchema<{ id: number }>((input) => {
      if (
        typeof input !== "object" ||
        input === null ||
        typeof (input as Record<string, unknown>).id !== "number"
      ) {
        throw new Error("Expected { id: number }");
      }
      return input as { id: number };
    });
    expect(await adapter.parse({ id: 7 })).toEqual({ id: 7 });
  });

  test("async parse", async () => {
    const adapter = customSchema<string>(async (input) => {
      await Promise.resolve();
      if (typeof input !== "string") {
        throw new Error("not a string");
      }
      return input.toUpperCase();
    });
    expect(await adapter.parse("hi")).toBe("HI");
  });

  test("validation errors propagate", () => {
    const adapter = customSchema<string>((input) => {
      if (typeof input !== "string") {
        throw new Error("required: string");
      }
      return input;
    });
    return expect(adapter.parse(42)).rejects.toThrow("required: string");
  });

  test("toJsonSchema is forwarded when provided", () => {
    const adapter = customSchema<string>(
      (input) => input as string,
      {
        toJsonSchema: () => ({ type: "string" }),
      }
    );
    expect(adapter.toJsonSchema?.()).toEqual({ type: "string" });
  });

  test("toJsonSchema is undefined by default", () => {
    const adapter = customSchema<string>((input) => input as string);
    expect(adapter.toJsonSchema).toBeUndefined();
  });
});
