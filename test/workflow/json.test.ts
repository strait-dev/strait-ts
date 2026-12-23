import { expect, test } from "bun:test";
import { Result } from "effect";
import { toJson } from "../../src/workflow/protocol/json";

test("a field with the name __proto__ stays a field and gives the value no other prototype", () => {
  const given = JSON.parse(
    '{"user":"eve","__proto__":{"admin":true},"in":[{"__proto__":{"admin":true}}]}'
  );
  const json = Result.getOrThrow(toJson(given)) as Record<string, unknown>;
  expect(json.admin).toBeUndefined();
  expect(Object.keys(json)).toEqual(["user", "__proto__", "in"]);
  expect(JSON.stringify(json)).toBe(JSON.stringify(given));
});
