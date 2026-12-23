/**
 * The tool catalog: the worker checks its tools when it starts, with the rules the gateway applies to
 * `tool_catalog` (`CheckToolCatalog` in the server), so a bad tool stops the worker at once and with
 * the fix instead of being refused later.
 *
 * @module
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create, toBinary } from "@bufbuild/protobuf";
import { Effect, Option, Schema } from "effect";

import { readDuration } from "../duration";
import type { ToolDefinition } from "../worker/_generated/worker/v1/worker_pb";
import {
  ToolCatalogSchema,
  ToolDefinitionSchema,
} from "../worker/_generated/worker/v1/worker_pb";
import { describe, WorkerError } from "../worker/errors";
import { Limits } from "../worker/protocol";
import type { AnyTool } from "./define";
import { inputJsonSchema } from "./schema";

/** The `ToolCatalog` message the worker sends after `connected`. */
export type ToolCatalogInit = MessageInitShape<typeof ToolCatalogSchema>;

/** The catalog and the tools by name, once every tool passed. */
export interface CheckedTools {
  readonly byName: ReadonlyMap<string, AnyTool>;
  readonly catalog: ToolCatalogInit;
}

const CODE = "tool_catalog_invalid";
const NAME = /^[a-zA-Z0-9_-]{1,64}$/u;
const ENCODER = new TextEncoder();
const encodeJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Json)
);

const refuse = (what: string, fix: string): WorkerError =>
  WorkerError.make({ code: CODE, message: describe(what, fix, CODE) });

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** True when the value nests deeper than `levels`; it stops one level past the limit. */
const nestsDeeperThan = (value: unknown, levels: number): boolean => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (levels === 0) {
    return true;
  }
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.some((child) => nestsDeeperThan(child, levels - 1));
};

const describesObject = (schema: JsonObject): boolean => {
  const { type } = schema;
  return Array.isArray(type)
    ? type.length === 1 && type[0] === "object"
    : type === "object";
};

/** Every `$ref` of the schema, so one that leaves the schema can be refused. */
const refsOf = (value: unknown): readonly string[] => {
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const own =
    isObject(value) && typeof value.$ref === "string" ? [value.$ref] : [];
  const children = Array.isArray(value) ? value : Object.values(value);
  return [...own, ...children.flatMap(refsOf)];
};

/** Reads a JSON Pointer (RFC 6901) to a field; the empty pointer, the whole input, is not one. */
const splitPointer = (pointer: string): Option.Option<readonly string[]> => {
  if (
    ENCODER.encode(pointer).length > Limits.toolHiddenFieldBytes ||
    !pointer.startsWith("/")
  ) {
    return Option.none();
  }
  const tokens = pointer.slice(1).split("/");
  if (
    tokens.some((token) =>
      token.replaceAll("~0", "").replaceAll("~1", "").includes("~")
    )
  ) {
    return Option.none();
  }
  // ~1 first, so that ~01 becomes ~1 and not a slash.
  return Option.some(
    tokens.map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
  );
};

/** Follows a `$ref` inside the schema, such as `#/$defs/card`. */
const resolveRef = (root: JsonObject, ref: string): unknown => {
  if (ref === "#") {
    return root;
  }
  return Option.match(splitPointer(ref.slice(1)), {
    onNone: () => undefined,
    onSome: (tokens) =>
      tokens.reduce<unknown>(
        (node, token) => (isObject(node) ? node[token] : undefined),
        root
      ),
  });
};

const schemasIn = (value: unknown): readonly JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** The schemas that describe the same value as `schema`. */
const sameValue = (
  root: JsonObject,
  schema: JsonObject
): readonly unknown[] => [
  typeof schema.$ref === "string" ? resolveRef(root, schema.$ref) : undefined,
  schema.then,
  schema.else,
  ...schemasIn(schema.allOf),
  ...schemasIn(schema.anyOf),
  ...schemasIn(schema.oneOf),
];

/** The schemas of the value one token below `schema`; `*` is every item of a list. */
const childSchemas = (
  schema: JsonObject,
  token: string
): readonly unknown[] => {
  const items =
    token === "*"
      ? [
          schema.items,
          ...schemasIn(schema.prefixItems),
          ...schemasIn(schema.items),
        ]
      : [];
  const properties = isObject(schema.properties) ? schema.properties : {};
  return [...items, properties[token]];
};

/** Whether the input the schema describes can hold the field the tokens lead to. */
const hasField = (root: JsonObject, tokens: readonly string[]): boolean => {
  const seen = new Map<JsonObject, Set<number>>();
  const queue: { readonly schema: unknown; readonly left: number }[] = [
    { schema: root, left: tokens.length },
  ];
  for (let step = queue.pop(); step !== undefined; step = queue.pop()) {
    const { schema, left } = step;
    if (!isObject(schema)) {
      continue;
    }
    if (left === 0) {
      return true;
    }
    const visits = seen.get(schema) ?? new Set<number>();
    if (visits.has(left)) {
      continue;
    }
    visits.add(left);
    seen.set(schema, visits);
    for (const same of sameValue(root, schema)) {
      queue.push({ schema: same, left });
    }
    const token = tokens.at(-left) ?? "";
    for (const child of childSchemas(schema, token)) {
      queue.push({ schema: child, left: left - 1 });
    }
  }
  return false;
};

const checkHiddenFields = (
  tool: AnyTool,
  schema: JsonObject
): Effect.Effect<void, WorkerError> => {
  const fields = tool.hiddenFields ?? [];
  if (fields.length > Limits.toolHiddenFields) {
    return Effect.fail(
      refuse(
        `The tool "${tool.name}" has ${fields.length} hidden fields, over the limit of ${Limits.toolHiddenFields}`,
        "Hide a parent object instead of each of its fields"
      )
    );
  }
  for (const field of fields) {
    const tokens = splitPointer(field);
    if (Option.isNone(tokens)) {
      return Effect.fail(
        refuse(
          `The hidden field "${field}" of the tool "${tool.name}" is not a JSON Pointer`,
          "Write it as a JSON Pointer such as /card/number, with * for every item of a list"
        )
      );
    }
    if (!hasField(schema, tokens.value)) {
      return Effect.fail(
        refuse(
          `The hidden field "${field}" of the tool "${tool.name}" is not in its input schema`,
          "Name a field the input schema has, or remove it from hiddenFields"
        )
      );
    }
  }
  return Effect.void;
};

const checkLimits = (tool: AnyTool): Effect.Effect<void, WorkerError> => {
  if (!NAME.test(tool.name)) {
    return Effect.fail(
      refuse(
        `The tool name "${tool.name}" is not 1 to 64 letters, digits, underscores or hyphens`,
        "Rename the tool with only those characters, such as refund_order, as model providers require"
      )
    );
  }
  const descriptionBytes = ENCODER.encode(tool.description ?? "").length;
  if (descriptionBytes > Limits.toolDescriptionBytes) {
    return Effect.fail(
      refuse(
        `The description of the tool "${tool.name}" is ${descriptionBytes} bytes, over the limit of ${Limits.toolDescriptionBytes}`,
        "Shorten description to a plain sentence or two"
      )
    );
  }
  return Effect.void;
};

/** The timeout of a tool in milliseconds; 0, as the wire says it, for the default of the server. */
const timeoutOf = (tool: AnyTool): Effect.Effect<number, WorkerError> => {
  if (tool.timeout === undefined) {
    return Effect.succeed(0);
  }
  const read = readDuration("timeout", tool.timeout, {
    least: 1,
    most: Limits.toolTimeoutMs,
  });
  return typeof read === "number"
    ? Effect.succeed(read)
    : Effect.fail(refuse(`In the tool "${tool.name}", ${read.what}`, read.fix));
};

/** Checks one tool and gives its `ToolDefinition`. */
const definitionOf = Effect.fn("definitionOf")(function* (tool: AnyTool) {
  yield* checkLimits(tool);
  const timeoutMs = yield* timeoutOf(tool);
  const schema = yield* inputJsonSchema(tool.input).pipe(
    Effect.mapError((reason) =>
      refuse(
        `The input schema of the tool "${tool.name}" could not be turned into JSON Schema (${reason})`,
        "Use only types JSON Schema can describe in the input"
      )
    )
  );
  if (Option.isNone(schema)) {
    return yield* refuse(
      `The input schema of the tool "${tool.name}" gives no JSON Schema`,
      "Use a library that implements Standard JSON Schema (Zod 4.2+, ArkType, Effect Schema), or wrap a Valibot schema with toStandardJsonSchema from @valibot/to-json-schema"
    );
  }
  const json = schema.value;
  if (!describesObject(json)) {
    return yield* refuse(
      `The input schema of the tool "${tool.name}" does not describe an object`,
      'Make the input an object schema, such as { "type": "object" } with properties'
    );
  }
  if (nestsDeeperThan(json, Limits.toolSchemaDepth)) {
    return yield* refuse(
      `The input schema of the tool "${tool.name}" nests deeper than ${Limits.toolSchemaDepth} levels`,
      "Flatten the input"
    );
  }
  const outside = refsOf(json).find((ref) => !ref.startsWith("#"));
  if (outside !== undefined) {
    return yield* refuse(
      `The input schema of the tool "${tool.name}" refers to "${outside}", outside itself`,
      "Keep every definition inside the schema, under $defs"
    );
  }
  const text = yield* encodeJson(json).pipe(
    Effect.mapError(() =>
      refuse(
        `The JSON Schema of the tool "${tool.name}" is not JSON`,
        "Use only types JSON Schema can describe in the input"
      )
    )
  );
  const bytes = ENCODER.encode(text);
  if (bytes.length > Limits.toolSchemaBytes) {
    return yield* refuse(
      `The input schema of the tool "${tool.name}" is ${bytes.length} bytes, over the limit of ${Limits.toolSchemaBytes}`,
      "Shorten the schema: fewer fields, shorter descriptions"
    );
  }
  yield* checkHiddenFields(tool, json);
  return create(ToolDefinitionSchema, {
    name: tool.name,
    description: tool.description ?? "",
    inputSchemaJson: bytes,
    hiddenFields: [...(tool.hiddenFields ?? [])],
    timeoutMs: BigInt(timeoutMs),
  });
});

/**
 * Checks the tools of a worker and builds its catalog. Two tools with one name, a tool named like a
 * job, a name a model provider refuses, an input that is not an object, a hidden field the input does
 * not have, or a size over the gateway's limits fails with `tool_catalog_invalid`.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { checkTools } from "@strait/ts/effect";
 *
 * const checked = Effect.runPromise(checkTools([], new Set()));
 * ```
 */
export const checkTools = Effect.fn("checkTools")(function* (
  tools: readonly AnyTool[],
  jobSlugs: ReadonlySet<string>
) {
  if (tools.length > Limits.tools) {
    return yield* refuse(
      `The worker has ${tools.length} tools, over the limit of ${Limits.tools}`,
      "Split the tools across workers"
    );
  }
  const byName = new Map<string, AnyTool>();
  const definitions: ToolDefinition[] = [];
  for (const tool of tools) {
    if (byName.has(tool.name)) {
      return yield* refuse(
        `Two tools have the name "${tool.name}"`,
        "Give each tool of the worker its own name"
      );
    }
    if (jobSlugs.has(tool.name)) {
      return yield* refuse(
        `The tool "${tool.name}" has the slug of a job of the worker`,
        "Give the tool a name no job of the worker uses"
      );
    }
    byName.set(tool.name, tool);
    definitions.push(yield* definitionOf(tool));
  }
  const catalog = create(ToolCatalogSchema, { tools: definitions });
  const size = toBinary(ToolCatalogSchema, catalog).length;
  if (size > Limits.toolCatalogBytes) {
    return yield* refuse(
      `The tool catalog is ${size} bytes, over the limit of ${Limits.toolCatalogBytes}`,
      "Shorten the input schemas and descriptions, or split the tools across workers"
    );
  }
  const checked: CheckedTools = { catalog, byName };
  return checked;
});
