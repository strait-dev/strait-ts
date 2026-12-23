import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { checkTools } from "../../src/tools/catalog";
import type { AnyTool } from "../../src/tools/define";
import { Limits } from "../../src/worker/protocol";

type JsonSchema = Readonly<Record<string, unknown>>;

/** A schema that gives exactly this JSON Schema, as any library could. */
const giving = (json: JsonSchema | (() => JsonSchema)): AnyTool["input"] =>
  ({
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: unknown) => ({ value }),
      jsonSchema: {
        input: () => (typeof json === "function" ? json() : json),
        output: () => ({}),
      },
    },
  }) as never;

const EMPTY: JsonSchema = { type: "object" };

const tool = (
  json: JsonSchema | (() => JsonSchema) = EMPTY,
  over: Partial<AnyTool> = {}
): AnyTool => ({
  _tag: "Tool",
  name: "charge",
  input: giving(json),
  output: giving(EMPTY),
  run: () => null,
  ...over,
});

const check = (...tools: AnyTool[]) =>
  Effect.runPromise(checkTools(tools, new Set()));

const refusal = async (...tools: AnyTool[]): Promise<string> => {
  const error = await Effect.runPromise(
    Effect.flip(checkTools(tools, new Set()))
  );
  expect(error.code).toBe("tool_catalog_invalid");
  return error.message;
};

const nested = (levels: number): JsonSchema => {
  let schema: JsonSchema = { type: "string" };
  for (let level = 0; level < levels; level += 1) {
    schema = { items: schema };
  }
  return { type: "object", items: schema };
};

describe("checkTools: a refusal says what is wrong and how to fix it", () => {
  test("more tools than a worker may serve", async () => {
    const many = Array.from({ length: Limits.tools + 1 }, (_, i) =>
      tool(EMPTY, { name: `t${i}` })
    );
    expect(await refusal(...many)).toContain(
      `${Limits.tools + 1} tools, over the limit of ${Limits.tools}`
    );
    expect((await check(...many.slice(1))).byName.size).toBe(Limits.tools);
  });

  test("a description is measured in bytes, not in characters", async () => {
    const most = "é".repeat(Limits.toolDescriptionBytes / 2);
    await check(tool(EMPTY, { description: most }));
    expect(await refusal(tool(EMPTY, { description: `${most}a` }))).toContain(
      `${Limits.toolDescriptionBytes + 1} bytes`
    );
  });

  test("a timeout that is not from 1 ms to 24 hours", async () => {
    for (const timeout of [0.5, -1, Limits.toolTimeoutMs + 1, Number.NaN]) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(await refusal(tool(EMPTY, { timeout }))).toContain(
        `timeout is ${timeout} ms`
      );
    }
    expect(await refusal(tool(EMPTY, { timeout: "soon" as never }))).toContain(
      'In the tool "charge", timeout is not a duration'
    );
    const { catalog } = await check(tool(EMPTY, { timeout: "24h" }));
    expect(catalog.tools?.[0]?.timeoutMs).toBe(BigInt(Limits.toolTimeoutMs));
  });

  test("a schema whose JSON Schema cannot be made gives the reason of the library", async () => {
    const broken = tool(() => {
      throw new Error("Date cannot be represented");
    });
    expect(await refusal(broken)).toContain("Date cannot be represented");
  });

  test("a JSON Schema that is not JSON", async () => {
    expect(await refusal(tool({ type: "object", default: 10n }))).toContain(
      "is not JSON"
    );
  });

  test("a schema that takes more than an object", async () => {
    await check(tool({ type: ["object"] }));
    expect(await refusal(tool({ type: ["object", "null"] }))).toContain(
      "does not describe an object"
    );
  });

  test("a schema that nests too deep", async () => {
    // The root and the innermost schema are levels too.
    await check(tool(nested(Limits.toolSchemaDepth - 2)));
    expect(await refusal(tool(nested(Limits.toolSchemaDepth)))).toContain(
      `deeper than ${Limits.toolSchemaDepth} levels`
    );
  });

  test("a reference that leaves the schema, however deep", async () => {
    const outside = {
      type: "object",
      anyOf: [{ properties: { a: { $ref: "https://example.com/a.json" } } }],
    };
    expect(await refusal(tool(outside))).toContain(
      '"https://example.com/a.json", outside itself'
    );
  });

  test("a schema and a catalog over their sizes", async () => {
    const big = (bytes: number) => ({
      type: "object",
      description: "x".repeat(bytes),
    });
    expect(await refusal(tool(big(Limits.toolSchemaBytes)))).toContain(
      "The input schema"
    );
    const almost = Array.from({ length: 9 }, (_, i) =>
      tool(big(Limits.toolSchemaBytes - 100), { name: `t${i}` })
    );
    expect(await refusal(...almost)).toContain("The tool catalog is");
    await check(...almost.slice(0, 7));
  });
});

describe("checkTools: hidden fields", () => {
  const card: JsonSchema = {
    type: "object",
    properties: {
      "a/b": { type: "string" },
      "m~n": { type: "string" },
      number: { type: "string" },
    },
  };
  const accepts = async (json: JsonSchema, ...fields: string[]) => {
    const { catalog } = await check(tool(json, { hiddenFields: fields }));
    expect(catalog.tools?.[0]?.hiddenFields).toEqual(fields);
  };
  const refuses = (json: JsonSchema, field: string) =>
    refusal(tool(json, { hiddenFields: [field] }));

  test("a pointer with escaped slashes and tildes names its field", async () => {
    await accepts(card, "/a~1b", "/m~0n", "/number");
    expect(await refuses(card, "/a/b")).toContain("not in its input schema");
  });

  test("a pointer that is not one", async () => {
    const wrong = ["", "number", "/a~2b", `/${"n".repeat(600)}`];
    for (const field of wrong) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(await refuses(card, field)).toContain("is not a JSON Pointer");
    }
  });

  test("too many of them", async () => {
    const fields = Array.from(
      { length: Limits.toolHiddenFields + 1 },
      () => "/number"
    );
    expect(await refusal(tool(card, { hiddenFields: fields }))).toContain(
      `over the limit of ${Limits.toolHiddenFields}`
    );
  });

  test("a field behind a reference, a composition or a condition is found", async () => {
    const withDefs = (more: JsonSchema): JsonSchema => ({
      type: "object",
      $defs: { card },
      ...more,
    });
    const ref = { $ref: "#/$defs/card" };
    await accepts(withDefs({ properties: { card: ref } }), "/card/number");
    await accepts(withDefs({ allOf: [ref] }), "/number");
    await accepts(withDefs({ anyOf: [EMPTY, ref] }), "/number");
    await accepts(withDefs({ oneOf: [ref] }), "/number");
    // biome-ignore lint/suspicious/noThenProperty: a keyword of JSON Schema
    await accepts(withDefs({ then: ref }), "/number");
    await accepts(withDefs({ else: ref }), "/number");
  });

  test("a schema that refers to itself ends the search, and its own fields are found at any depth", async () => {
    const tree: JsonSchema = {
      type: "object",
      properties: { secret: { type: "string" }, child: { $ref: "#" } },
    };
    await accepts(tree, "/child/child/secret");
    expect(await refuses(tree, "/child/child/nothing")).toContain(
      "not in its input schema"
    );
    expect(
      await refuses({ type: "object", $ref: "#/$defs/gone" }, "/number")
    ).toContain("not in its input schema");
  });

  test("a star stands for the items of a list, and of a tuple", async () => {
    const list = (more: JsonSchema): JsonSchema => ({
      type: "object",
      properties: { cards: { type: "array", ...more } },
    });
    await accepts(list({ items: card }), "/cards/*/number");
    await accepts(list({ prefixItems: [EMPTY, card] }), "/cards/*/number");
    expect(await refuses(list({ items: card }), "/cards/number")).toContain(
      "not in its input schema"
    );
  });
});
