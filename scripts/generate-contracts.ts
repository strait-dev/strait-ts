/**
 * Generates the REST client of `@strait/ts` from the pinned server contract, `contracts/openapi.json`.
 *
 *   bun run generate:contracts
 *
 * It writes five files to `src/client/_generated/`:
 *
 * - `types.ts`: a plain TypeScript type for every component schema, and `Operations`, the input and output of every
 *   operation. It imports nothing from Effect, so the Promise API can name these types.
 * - `schemas.ts`: an Effect Schema for every component, typed by `types.ts`.
 * - `operations.ts`: the operation table: method, path, domain, method name, and the schemas of each part.
 * - `domains.ts` and `effect-domains.ts`: the `PromiseDomains` and `EffectDomains` interfaces, one method per operation,
 *   with its summary. They are two files so that the Promise entry carries no Effect type.
 *
 * Names come from the spec: a domain from the first tag, a method from the `operationId` with the domain's noun taken
 * out (`list-run-events` in Runs is `runs.listEvents`). Path, query and body fields that hold a public id get the
 * branded id type of `src/client/ids.ts`. `test/generated.test.ts` runs {@link render} and fails when a committed file
 * differs, so the files never drift from the contract.
 *
 * @module
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
  Array as Arr,
  Console,
  Effect,
  FileSystem,
  Order,
  Path,
  Schema,
  String as Str,
} from "effect";

/** The spec the generator reads, relative to the repository root. */
export const SPEC_PATH = "contracts/openapi.json";

/** Where the generated files go, relative to the repository root. */
export const OUTPUT_DIR = "src/client/_generated";

/** Tags whose operations are not part of the SDK, with the reason. */
const PRUNED_TAGS: Readonly<Record<string, string>> = {
  "CLI Auth": "device codes belong to the strait CLI",
};

/** Domains whose name is not the camel case of their tag. */
const DOMAIN_NAMES: Readonly<Record<string, string>> = {
  "Admin DLQ": "deadLetters",
  "API Keys": "apiKeys",
  RBAC: "rbac",
  SDK: "sdk",
};

/** The noun of a domain, taken out of its method names. */
const DOMAIN_NOUNS: Readonly<Record<string, readonly string[]>> = {
  "Admin DLQ": ["dead", "letter"],
};

/** Fields that hold a public id, and the branded type of `src/client/ids.ts` they get. */
const ID_FIELDS: Readonly<Record<string, string>> = {
  run_id: "RunId",
  parent_run_id: "RunId",
  child_run_id: "RunId",
  replay_of_run_id: "RunId",
  replay_run_id: "RunId",
  retry_of_run_id: "RunId",
  continued_from_run_id: "RunId",
  job_run_id: "RunId",
  pipeline_run_id: "RunId",
  workflow_run_id: "RunId",
  job_id: "JobId",
  depends_on_job_id: "JobId",
  pipeline_id: "PipelineId",
  workflow_id: "WorkflowId",
  project_id: "ProjectId",
  environment_id: "EnvironmentId",
  event_source_id: "EventSourceId",
  schedule_id: "ScheduleId",
  worker_id: "WorkerId",
  deployment_id: "DeploymentId",
};

/** Components whose `id` field is a public id. */
const ID_OF_COMPONENT: Readonly<Record<string, string>> = {
  Run: "RunId",
  JobRun: "RunId",
  SpawnedRun: "RunId",
  TriggeredJob: "RunId",
  PipelineRun: "RunId",
  WorkflowRunResponse: "RunId",
  Job: "JobId",
  Pipeline: "PipelineId",
  WorkflowResponse: "WorkflowId",
  Project: "ProjectId",
  EnvironmentResponse: "EnvironmentId",
  EventSource: "EventSourceId",
  ScheduleResponse: "ScheduleId",
  Worker: "WorkerId",
  DeploymentResponse: "DeploymentId",
};

/** The headers that carry an idempotency key. The client sets the first when the caller gives none. */
const IDEMPOTENCY_HEADERS = ["Idempotency-Key", "X-Idempotency-Key"];

/** How the API says that an operation takes a key, when its `parameters` do not have the header. */
const TAKES_A_KEY =
  /repeated request with the same Idempotency-Key returns the first answer/u;
const KEY_PARAMETER: Parameter = {
  in: "header",
  name: "Idempotency-Key",
  description:
    "A repeated request with the same key returns the first answer and does nothing twice.",
  schema: { type: "string" },
};

// --- The parts of an OpenAPI 3.1 document the generator reads -------------------------------------------------------

/** A JSON Schema of the spec, as far as the generator reads it. */
export interface JsonSchema {
  readonly $ref?: string | undefined;
  readonly additionalProperties?: boolean | JsonSchema | undefined;
  readonly allOf?: readonly JsonSchema[] | undefined;
  readonly anyOf?: readonly JsonSchema[] | undefined;
  readonly contentEncoding?: string | undefined;
  readonly description?: string | undefined;
  readonly enum?: readonly (string | number | boolean | null)[] | undefined;
  readonly items?: JsonSchema | undefined;
  readonly nullable?: boolean | undefined;
  readonly oneOf?: readonly JsonSchema[] | undefined;
  readonly properties?: Readonly<Record<string, JsonSchema>> | undefined;
  readonly required?: readonly string[] | undefined;
  readonly type?: string | readonly string[] | undefined;
}

const JsonSchemaCodec: Schema.Codec<JsonSchema> = Schema.Struct({
  $ref: Schema.optional(Schema.String),
  contentEncoding: Schema.optional(Schema.String),
  type: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  enum: Schema.optional(
    Schema.Array(
      Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null])
    )
  ),
  items: Schema.optional(
    Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec)
  ),
  properties: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec)
    )
  ),
  required: Schema.optional(Schema.Array(Schema.String)),
  additionalProperties: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec),
    ])
  ),
  oneOf: Schema.optional(
    Schema.Array(
      Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec)
    )
  ),
  anyOf: Schema.optional(
    Schema.Array(
      Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec)
    )
  ),
  allOf: Schema.optional(
    Schema.Array(
      Schema.suspend((): Schema.Codec<JsonSchema> => JsonSchemaCodec)
    )
  ),
  description: Schema.optional(Schema.String),
  nullable: Schema.optional(Schema.Boolean),
});

const Parameter = Schema.Struct({
  name: Schema.String,
  in: Schema.Literals(["path", "query", "header", "cookie"]),
  required: Schema.optional(Schema.Boolean),
  description: Schema.optional(Schema.String),
  schema: Schema.optional(JsonSchemaCodec),
});
type Parameter = typeof Parameter.Type;

const Media = Schema.Struct({ schema: Schema.optional(JsonSchemaCodec) });

const Operation = Schema.Struct({
  operationId: Schema.String,
  tags: Schema.optional(Schema.Array(Schema.String)),
  summary: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  parameters: Schema.optional(Schema.Array(Parameter)),
  requestBody: Schema.optional(
    Schema.Struct({
      required: Schema.optional(Schema.Boolean),
      content: Schema.optional(Schema.Record(Schema.String, Media)),
    })
  ),
  responses: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        content: Schema.optional(Schema.Record(Schema.String, Media)),
      })
    )
  ),
});
type Operation = typeof Operation.Type;

const PathItem = Schema.Struct({
  parameters: Schema.optional(Schema.Array(Parameter)),
  get: Schema.optional(Operation),
  post: Schema.optional(Operation),
  put: Schema.optional(Operation),
  patch: Schema.optional(Operation),
  delete: Schema.optional(Operation),
});

/** The OpenAPI document, as far as the generator reads it. */
export const OpenApiDocument = Schema.Struct({
  paths: Schema.Record(Schema.String, PathItem),
  components: Schema.Struct({
    schemas: Schema.Record(Schema.String, JsonSchemaCodec),
  }),
});

/** The decoded OpenAPI document. */
export type OpenApiDocument = typeof OpenApiDocument.Type;

/** Why generation failed. `code` is stable; `message` says the fix. */
export class GenerateContractsError extends Schema.TaggedError<
  GenerateContractsError,
  { readonly brand: unique symbol }
>()("GenerateContractsError", {
  code: Schema.Literals([
    "contracts.spec_invalid",
    "contracts.name_collision",
    "contracts.unsupported_schema",
    "contracts.generated_drift",
  ]),
  message: Schema.String,
}) {}

// --- Text helpers --------------------------------------------------------------------------------------------------

const escapes: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};
const escapePattern = /["\\\n\r\t\u2028\u2029]/gu;

/** A double-quoted TypeScript string literal. */
export const quote = (value: string): string =>
  `"${value.replace(escapePattern, (char) => escapes[char] ?? char)}"`;

const identifierPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/** A property key: bare when it is an identifier, quoted otherwise. */
const propertyKey = (name: string): string =>
  identifierPattern.test(name) ? name : quote(name);

/** A TSDoc comment of one or more paragraphs, indented. */
const docComment = (paragraphs: readonly string[], indent: string): string => {
  const lines = Arr.flatMap(
    Arr.filter(paragraphs, (paragraph) => paragraph.trim().length > 0),
    (paragraph: string, index) => [
      ...(index > 0 ? [""] : []),
      ...paragraph.trim().replaceAll("*/", "*\\/").split("\n"),
    ]
  );
  if (lines.length === 0) {
    return "";
  }
  return `${indent}/**\n${lines.map((line) => `${indent} *${line.length > 0 ? ` ${line}` : ""}`).join("\n")}\n${indent} */\n`;
};

const camelCase = (words: readonly string[]): string =>
  words
    .map((word, index) =>
      index === 0
        ? word.toLowerCase()
        : `${word.charAt(0).toUpperCase()}${word.slice(1).toLowerCase()}`
    )
    .join("");

const refName = (ref: string): string => ref.split("/").at(-1) ?? ref;

const WHITESPACE = /\s+/u;
const SUCCESS_CODE = /^2\d\d$/u;

// --- Naming --------------------------------------------------------------------------------------------------------

/** The domain of a tag: `Job Groups` is `jobGroups`. */
export const domainName = (tag: string): string =>
  DOMAIN_NAMES[tag] ?? camelCase(tag.split(WHITESPACE));

const singular = (word: string): string =>
  word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;

const nounOf = (tag: string): readonly string[] =>
  DOMAIN_NOUNS[tag] ?? tag.toLowerCase().split(WHITESPACE).map(singular);

const findSequence = (
  words: readonly string[],
  noun: readonly string[]
): number =>
  words.findIndex((_, start) =>
    noun.every((part, offset) => {
      const word = words[start + offset];
      return word !== undefined && singular(word) === part;
    })
  );

/** The method of an operation in its domain: `list-run-events` in Runs is `listEvents`. */
export const methodName = (operationId: string, tag: string): string => {
  const words = operationId.split("-");
  const noun = nounOf(tag);
  const start = findSequence(words, noun);
  if (start < 0) {
    return camelCase(words);
  }
  const rest = [...words.slice(0, start), ...words.slice(start + noun.length)];
  return rest.length === 0 ? camelCase(words) : camelCase(rest);
};

// --- Types and schemas of JSON Schemas ------------------------------------------------------------------------------

interface Shape {
  readonly nullable: boolean;
  readonly types: readonly string[];
}

const shapeOf = (schema: JsonSchema): Shape => {
  const declared = schema.type ?? [];
  const raw = typeof declared === "string" ? [declared] : declared;
  const types = raw.filter((type) => type !== "null" && type.length > 0);
  const objectLike =
    types.length === 0 &&
    (schema.properties !== undefined ||
      schema.additionalProperties !== undefined);
  return {
    types: objectLike ? ["object"] : types,
    nullable: raw.includes("null") || schema.nullable === true,
  };
};

const literal = (value: string | number | boolean | null): string =>
  typeof value === "string" ? quote(value) : String(value);

const isFreeForm = (schema: JsonSchema): boolean =>
  schema.$ref === undefined &&
  schema.enum === undefined &&
  schema.oneOf === undefined &&
  schema.anyOf === undefined &&
  shapeOf(schema).types.length === 0;

/** The id type of a field, when it holds a public id. */
const idOf = (
  field: string,
  schema: JsonSchema,
  component: string | undefined
): string | undefined => {
  if (!shapeOf(schema).types.includes("string") || schema.enum) {
    return;
  }
  if (field === "id" && component !== undefined) {
    return ID_OF_COMPONENT[component];
  }
  return ID_FIELDS[field];
};

interface Emitter {
  readonly array: (inner: string) => string;
  readonly boolean: string;
  readonly bytes: string;
  readonly id: (brand: string) => string;
  readonly integer: string;
  readonly literals: (values: readonly string[]) => string;
  readonly nullable: (inner: string) => string;
  readonly number: string;
  readonly record: (inner: string) => string;
  readonly ref: (name: string) => string;
  readonly string: string;
  readonly struct: (
    fields: readonly {
      readonly key: string;
      readonly expr: string;
      readonly optional: boolean;
      readonly doc: string | undefined;
    }[],
    indent: string
  ) => string;
  readonly union: (members: readonly string[]) => string;
  readonly unknown: string;
}

const typeEmitter: Emitter = {
  ref: (name) => name,
  id: (brand) => brand,
  unknown: "unknown",
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
  bytes: "Uint8Array",
  literals: (values) => values.join(" | "),
  union: (members) => members.map((member) => `(${member})`).join(" | "),
  nullable: (inner) => `(${inner}) | null`,
  array: (inner) => `ReadonlyArray<${inner}>`,
  record: (inner) => `{ readonly [key: string]: ${inner} }`,
  struct: (fields, indent) =>
    fields.length === 0
      ? "{}"
      : `{\n${fields
          .map(
            (field) =>
              `${field.doc ? docComment([field.doc], `${indent}  `) : ""}${indent}  readonly ${field.key}${field.optional ? "?" : ""}: ${field.expr}${field.optional ? " | undefined" : ""};`
          )
          .join("\n")}\n${indent}}`,
};

const schemaEmitter: Emitter = {
  ref: (name) => name,
  id: (brand) => `Ids.${brand}`,
  unknown: "Schema.Unknown",
  string: "Schema.String",
  number: "Schema.Finite",
  integer: "Schema.Int",
  boolean: "Schema.Boolean",
  bytes: "Schema.Uint8Array",
  literals: (values) =>
    values.length === 1
      ? `Schema.Literal(${values[0]})`
      : `Schema.Literals([${values.join(", ")}])`,
  union: (members) => `Schema.Union([${members.join(", ")}])`,
  nullable: (inner) => `Schema.NullOr(${inner})`,
  array: (inner) => `Schema.Array(${inner})`,
  record: (inner) => `Schema.Record(Schema.String, ${inner})`,
  struct: (fields, indent) =>
    fields.length === 0
      ? "Schema.Struct({})"
      : `Schema.Struct({\n${fields
          .map(
            (field) =>
              `${field.doc ? docComment([field.doc], `${indent}  `) : ""}${indent}  ${field.key}: ${field.optional ? `Schema.optional(${field.expr})` : field.expr},`
          )
          .join("\n")}\n${indent}})`,
};

interface Context {
  readonly component: string | undefined;
  readonly emit: Emitter;
  readonly indent: string;
}

const baseExpr = (
  schema: JsonSchema,
  type: string,
  field: string | undefined,
  context: Context
): string => {
  const { emit } = context;
  switch (type) {
    case "string": {
      const brand =
        field === undefined
          ? undefined
          : idOf(field, schema, context.component);
      return brand ? emit.id(brand) : emit.string;
    }
    case "integer":
      return emit.integer;
    case "number":
      return emit.number;
    case "boolean":
      return emit.boolean;
    case "array":
      return emit.array(
        schema.items ? expr(schema.items, undefined, context) : emit.unknown
      );
    case "object":
      return objectExpr(schema, context);
    default:
      return emit.unknown;
  }
};

const expr = (
  schema: JsonSchema,
  field: string | undefined,
  context: Context
): string => {
  const { emit } = context;
  if (schema.$ref !== undefined) {
    return emit.ref(refName(schema.$ref));
  }
  const shape = shapeOf(schema);
  const members = schema.oneOf ?? schema.anyOf;
  let inner: string;
  if (members && members.length > 0) {
    inner = emit.union(
      members.map((member) => expr(member, undefined, context))
    );
  } else if (schema.allOf && schema.allOf.length === 1 && schema.allOf[0]) {
    inner = expr(schema.allOf[0], field, context);
  } else if (schema.enum && schema.enum.length > 0) {
    const values = schema.enum.filter((value) => value !== null);
    inner = emit.literals(values.map(literal));
  } else if (shape.types.length === 0) {
    return emit.unknown;
  } else if (shape.types.length === 1 && shape.types[0]) {
    inner = baseExpr(schema, shape.types[0], field, context);
  } else {
    inner = emit.union(
      shape.types.map((type) => baseExpr(schema, type, field, context))
    );
  }
  return shape.nullable ? emit.nullable(inner) : inner;
};

const objectExpr = (schema: JsonSchema, context: Context): string => {
  const { emit } = context;
  const properties = Object.entries(schema.properties ?? {}).filter(
    ([name]) => name !== "$schema"
  );
  if (properties.length === 0) {
    const values =
      typeof schema.additionalProperties === "object"
        ? expr(schema.additionalProperties, undefined, {
            ...context,
            component: undefined,
          })
        : emit.unknown;
    return emit.record(values);
  }
  const required = new Set(schema.required ?? []);
  const inner = { ...context, indent: `${context.indent}  ` };
  return emit.struct(
    properties.map(([name, property]) => ({
      key: propertyKey(name),
      expr: expr(property, name, { ...inner, component: undefined }),
      // A required field without a type takes no value at all in Effect Schema, so it is optional.
      optional: !required.has(name) || isFreeForm(property),
      doc: property.description,
    })),
    context.indent
  );
};

// Fields of a component get the component's name, so that its `id` can be branded.
const componentExpr = (
  name: string,
  schema: JsonSchema,
  emit: Emitter
): string => {
  const shape = shapeOf(schema);
  const context: Context = { emit, component: name, indent: "" };
  if (
    schema.$ref === undefined &&
    shape.types.length === 1 &&
    shape.types[0] === "object" &&
    Object.keys(schema.properties ?? {}).length > 0
  ) {
    const required = new Set(schema.required ?? []);
    const properties = Object.entries(schema.properties ?? {}).filter(
      ([field]) => field !== "$schema"
    );
    const struct = emit.struct(
      properties.map(([field, property]) => ({
        key: propertyKey(field),
        expr: expr(property, field, {
          emit,
          component: name,
          indent: "  ",
        }),
        optional: !required.has(field) || isFreeForm(property),
        doc: property.description,
      })),
      ""
    );
    return shape.nullable ? emit.nullable(struct) : struct;
  }
  return expr(schema, undefined, context);
};

// --- Operations ----------------------------------------------------------------------------------------------------

type Method = "get" | "post" | "put" | "patch" | "delete";
const METHODS: readonly Method[] = ["get", "post", "put", "patch", "delete"];

/** One operation of the spec, with the names and shapes the SDK gives it. */
export interface ParsedOperation {
  readonly body: JsonSchema | undefined;
  readonly bodyKind: "json" | "bytes" | undefined;
  readonly bodyRequired: boolean;
  readonly description: string | undefined;
  readonly domain: string;
  readonly headers: readonly Parameter[];
  readonly id: string;
  readonly idempotencyHeader: string | undefined;
  readonly method: Uppercase<Method>;
  readonly name: string;
  readonly path: string;
  readonly pathParams: readonly Parameter[];
  readonly query: readonly Parameter[];
  readonly response: JsonSchema | undefined;
  /** `bytes`: the answer is a stored value as it is, which the spec writes as a base64 string. */
  readonly responseKind: "json" | "bytes" | undefined;
  readonly stream: boolean;
  readonly summary: string | undefined;
  readonly tag: string;
}

const jsonSchemaOf = (
  content: Readonly<
    Partial<Record<string, { readonly schema?: JsonSchema | undefined }>>
  >
): JsonSchema | undefined =>
  content["application/json"]?.schema ??
  Object.entries(content).find(([type]) => type.includes("json"))?.[1]?.schema;

interface SuccessResponse {
  readonly kind: ParsedOperation["responseKind"];
  readonly schema: JsonSchema | undefined;
}

const NOTHING: SuccessResponse = { kind: undefined, schema: undefined };

/**
 * What an operation answers with. The spec writes stored bytes as `application/octet-stream`, or as a base64 string of
 * `application/json`; only the first names what is on the wire. A text type, such as `text/csv`, is a string.
 */
const successResponse = (operation: Operation): SuccessResponse => {
  const codes = Object.keys(operation.responses ?? {})
    .filter((code) => SUCCESS_CODE.test(code))
    .sort();
  const [first] = codes;
  const content =
    first === undefined ? undefined : operation.responses?.[first]?.content;
  if (content === undefined) {
    return NOTHING;
  }
  const schema = jsonSchemaOf(content);
  if (
    schema?.contentEncoding === "base64" ||
    (schema === undefined && "application/octet-stream" in content)
  ) {
    return { kind: "bytes", schema: undefined };
  }
  if (schema !== undefined) {
    return { kind: "json", schema };
  }
  return Object.keys(content).some((type) => type.startsWith("text/"))
    ? { kind: "json", schema: { type: "string" } }
    : NOTHING;
};

const parseOperation = (
  path: string,
  method: Method,
  operation: Operation,
  shared: readonly Parameter[]
): ParsedOperation => {
  const tag = operation.tags?.[0] ?? "Default";
  const parameters = [
    ...shared.filter(
      (parameter) =>
        !operation.parameters?.some(
          (own) => own.name === parameter.name && own.in === parameter.in
        )
    ),
    ...(operation.parameters ?? []),
  ];
  const content = operation.requestBody?.content ?? {};
  const jsonBody = jsonSchemaOf(content);
  const bytesBody = content["application/octet-stream"];
  let bodyKind: ParsedOperation["bodyKind"];
  if (jsonBody) {
    bodyKind = "json";
  } else if (bytesBody) {
    bodyKind = "bytes";
  }
  const named = parameters.filter((parameter) => parameter.in === "header");
  const headers =
    TAKES_A_KEY.test(operation.description ?? "") &&
    !named.some(({ name }) => name === KEY_PARAMETER.name)
      ? [...named, KEY_PARAMETER]
      : named;
  const response = successResponse(operation);
  return {
    id: operation.operationId,
    tag,
    method: method.toUpperCase() as Uppercase<Method>,
    path,
    domain: domainName(tag),
    name: methodName(operation.operationId, tag),
    summary: operation.summary,
    description: operation.description,
    pathParams: parameters.filter((parameter) => parameter.in === "path"),
    query: parameters.filter((parameter) => parameter.in === "query"),
    headers,
    body: jsonBody ?? (bytesBody ? { type: "string" } : undefined),
    bodyKind,
    bodyRequired: operation.requestBody?.required === true,
    response: response.schema,
    responseKind: response.kind,
    idempotencyHeader: IDEMPOTENCY_HEADERS.find((name) =>
      headers.some((header) => header.name === name)
    ),
    stream: operation.operationId.startsWith("stream-"),
  };
};

const byIdOrder = Order.mapInput(
  Str.Order,
  (operation: ParsedOperation) => `${operation.domain} ${operation.id}`
);

/** Every operation of the spec that the SDK serves, sorted by domain and id. Fails on a name used twice. */
export const parseOperations = (
  doc: OpenApiDocument
): Effect.Effect<readonly ParsedOperation[], GenerateContractsError> => {
  const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const operation = item[method];
      return operation
        ? [parseOperation(path, method, operation, item.parameters ?? [])]
        : [];
    })
  );
  const kept = Arr.sort(
    operations.filter((operation) => PRUNED_TAGS[operation.tag] === undefined),
    byIdOrder
  );
  const seen = new Map<string, string>();
  for (const operation of kept) {
    if (operation.stream) {
      continue;
    }
    const key = `${operation.domain}.${operation.name}`;
    const other = seen.get(key);
    if (other !== undefined) {
      return Effect.fail(
        GenerateContractsError.make({
          code: "contracts.name_collision",
          message: `${other} and ${operation.id} both become ${key}. Give one of them a name in DOMAIN_NOUNS of scripts/generate-contracts.ts.`,
        })
      );
    }
    seen.set(key, operation.id);
  }
  return Effect.succeed(kept);
};

// --- Component order -----------------------------------------------------------------------------------------------

const refsOf = (schema: JsonSchema): readonly string[] => [
  ...(schema.$ref ? [refName(schema.$ref)] : []),
  ...(schema.items ? refsOf(schema.items) : []),
  ...Object.values(schema.properties ?? {}).flatMap(refsOf),
  ...(typeof schema.additionalProperties === "object"
    ? refsOf(schema.additionalProperties)
    : []),
  ...[
    ...(schema.oneOf ?? []),
    ...(schema.anyOf ?? []),
    ...(schema.allOf ?? []),
  ].flatMap(refsOf),
];

/** Component names in an order where each comes after the components it uses. */
const componentOrder = (
  schemas: Readonly<Record<string, JsonSchema>>
): readonly string[] => {
  const order: string[] = [];
  const done = new Set<string>();
  const visit = (name: string): void => {
    if (done.has(name)) {
      return;
    }
    done.add(name);
    const schema = schemas[name];
    if (schema) {
      for (const dependency of refsOf(schema)) {
        visit(dependency);
      }
    }
    order.push(name);
  };
  for (const name of Object.keys(schemas).sort()) {
    visit(name);
  }
  return order;
};

// --- Files ---------------------------------------------------------------------------------------------------------

const HEADER = (purpose: string): string =>
  `// Generated by scripts/generate-contracts.ts from ${SPEC_PATH}. Do not edit: run \`bun run generate:contracts\`.\n// ${purpose}\n`;

const ID_TYPES = [
  "DeploymentId",
  "EnvironmentId",
  "EventSourceId",
  "JobId",
  "PipelineId",
  "ProjectId",
  "RunId",
  "ScheduleId",
  "WorkerId",
  "WorkflowId",
];

const parameterFields = (
  parameters: readonly Parameter[],
  emit: Emitter,
  indent: string
) =>
  parameters.map((parameter) => {
    const schema = parameter.schema ?? {};
    return {
      key: propertyKey(parameter.name),
      expr: expr(schema, parameter.name, {
        emit,
        component: undefined,
        indent,
      }),
      optional: parameter.in !== "path" && parameter.required !== true,
      doc: parameter.description,
    };
  });

const hasRequired = (parameters: readonly Parameter[]): boolean =>
  parameters.some(
    (parameter) => parameter.in === "path" || parameter.required === true
  );

/** The `input` type of an operation: its path, query, headers and body. */
const inputType = (operation: ParsedOperation): string => {
  const indent = "      ";
  const parts: string[] = [];
  const part = (
    key: string,
    required: boolean,
    type: string,
    doc: string
  ): void => {
    parts.push(
      `${docComment([doc], indent)}${indent}readonly ${key}${required ? "" : "?"}: ${type}${required ? "" : " | undefined"};`
    );
  };
  if (operation.pathParams.length > 0) {
    part(
      "path",
      true,
      typeEmitter.struct(
        parameterFields(operation.pathParams, typeEmitter, indent),
        indent
      ),
      "The path parameters."
    );
  }
  if (operation.query.length > 0) {
    part(
      "query",
      hasRequired(operation.query),
      typeEmitter.struct(
        parameterFields(operation.query, typeEmitter, indent),
        indent
      ),
      "The query parameters."
    );
  }
  if (operation.headers.length > 0) {
    part(
      "headers",
      hasRequired(operation.headers),
      typeEmitter.struct(
        parameterFields(operation.headers, typeEmitter, indent),
        indent
      ),
      operation.idempotencyHeader
        ? `The headers. The client sets \`${operation.idempotencyHeader}\` when you give none, and sends the same key on every retry.`
        : "The headers."
    );
  }
  if (operation.body) {
    part(
      "body",
      operation.bodyRequired,
      operation.bodyKind === "bytes"
        ? typeEmitter.bytes
        : expr(operation.body, undefined, {
            emit: typeEmitter,
            component: undefined,
            indent,
          }),
      "The request body."
    );
  }
  return parts.length === 0 ? "{}" : `{\n${parts.join("\n")}\n    }`;
};

/** Whether an operation can be called with no input. */
const inputOptional = (operation: ParsedOperation): boolean =>
  operation.pathParams.length === 0 &&
  !hasRequired(operation.query) &&
  !hasRequired(operation.headers) &&
  !(operation.body && operation.bodyRequired);

const outputType = (operation: ParsedOperation): string => {
  if (operation.responseKind === "bytes") {
    return "Uint8Array";
  }
  return operation.response
    ? expr(operation.response, undefined, {
        emit: typeEmitter,
        component: undefined,
        indent: "    ",
      })
    : "void";
};

const renderTypes = (
  doc: OpenApiDocument,
  operations: readonly ParsedOperation[]
): string => {
  const components = componentOrder(doc.components.schemas).map((name) => {
    const schema = doc.components.schemas[name] ?? {};
    const doc_ = docComment(
      [schema.description ?? `The ${name} object of the Strait API.`],
      ""
    );
    const body = componentExpr(name, schema, typeEmitter);
    return body.startsWith("{\n")
      ? `${doc_}export interface ${name} ${body}\n`
      : `${doc_}export type ${name} = ${body};\n`;
  });
  const entries = operations.map(
    (operation) =>
      `${docComment([`\`${operation.method} ${operation.path}\``], "  ")}  readonly ${quote(operation.id)}: {\n    readonly input: ${inputType(operation)};\n    readonly inputOptional: ${inputOptional(operation)};\n    readonly output: ${outputType(operation)};\n  };`
  );
  return `${HEADER("The types of the Strait REST API. No Effect import, so the Promise API can name them.")}
import type { ${ID_TYPES.join(", ")} } from "../ids";

${components.join("\n")}
/** The input and output of every operation, by operation id. */
export interface Operations {
${entries.join("\n")}
}
`;
};

const renderSchemas = (doc: OpenApiDocument): string => {
  const components = componentOrder(doc.components.schemas).map((name) => {
    const schema = doc.components.schemas[name] ?? {};
    return `${docComment([`The schema of {@link T.${name}}.`], "")}export const ${name}: Schema.Codec<T.${name}, unknown> = ${componentExpr(name, schema, schemaEmitter)};\n`;
  });
  return `${HEADER("The Effect Schema of every component of the Strait REST API.")}
import { Schema } from "effect";
import * as Ids from "../id-schemas";
import type * as T from "./types";

${components.join("\n")}`;
};

const optionalSchema = (
  parameters: readonly Parameter[],
  indent: string
): string =>
  parameters.length === 0
    ? "undefined"
    : schemaEmitter.struct(
        parameterFields(parameters, schemaEmitter, indent),
        indent
      );

const renderOperations = (operations: readonly ParsedOperation[]): string => {
  const entries = operations.map((operation) => {
    const indent = "    ";
    let body = "undefined";
    if (operation.bodyKind === "bytes") {
      body = "Schema.Uint8Array";
    } else if (operation.body) {
      body = expr(operation.body, undefined, {
        emit: schemaEmitter,
        component: undefined,
        indent,
      });
    }
    const response = operation.response
      ? expr(operation.response, undefined, {
          emit: schemaEmitter,
          component: undefined,
          indent,
        })
      : "undefined";
    return `  ${quote(operation.id)}: {
    id: ${quote(operation.id)},
    method: ${quote(operation.method)},
    path: ${quote(operation.path)},
    domain: ${quote(operation.domain)},
    name: ${quote(operation.name)},
    stream: ${operation.stream},
    pathParams: ${optionalSchema(operation.pathParams, indent)},
    query: ${optionalSchema(operation.query, indent)},
    headers: ${optionalSchema(operation.headers, indent)},
    body: ${body},
    bodyKind: ${operation.bodyKind ? quote(operation.bodyKind) : "undefined"},
    response: ${response},
    responseKind: ${operation.responseKind ? quote(operation.responseKind) : "undefined"},
    idempotencyHeader: ${operation.idempotencyHeader ? quote(operation.idempotencyHeader) : "undefined"},
  },`;
  });
  return `${HEADER("The operation table: method, path, names and the schema of each part of every operation.")}
import { Schema } from "effect";
import * as Ids from "../id-schemas";
import {
${[
  ...new Set(
    operations.flatMap((operation) =>
      [operation.body, operation.response].flatMap((schema) =>
        schema ? refsOf(schema) : []
      )
    )
  ),
]
  .sort()
  .map((name) => `  ${name},`)
  .join("\n")}
} from "./schemas";

/** Every operation of the Strait REST API that the SDK serves, by operation id. */
export const operations = {
${entries.join("\n")}
} as const;
`;
};

const methodDoc = (operation: ParsedOperation): string =>
  docComment(
    [
      operation.summary ?? operation.id,
      (operation.description ?? "").split("\n\n")[0] ?? "",
      `\`${operation.method} ${operation.path}\` (\`${operation.id}\`)`,
    ].filter(
      (paragraph, index, all) =>
        paragraph.length > 0 && all.indexOf(paragraph) === index
    ),
    "    "
  );

const renderDomains = (
  operations: readonly ParsedOperation[]
): { readonly promise: string; readonly effect: string } => {
  const domains = Arr.groupBy(
    operations.filter((operation) => !operation.stream),
    (operation) => operation.domain
  );
  const names = Object.keys(domains).sort();
  const block = (flavor: "promise" | "effect"): string =>
    names
      .map((domain) => {
        const members = (domains[domain] ?? []).map((operation) => {
          const input = `Operations[${quote(operation.id)}]["input"]`;
          const output = `Operations[${quote(operation.id)}]["output"]`;
          const result =
            flavor === "promise"
              ? `Promise<${output}>`
              : `Effect.Effect<${output}, StraitError>`;
          return `${methodDoc(operation)}    readonly ${propertyKey(operation.name)}: (input${inputOptional(operation) ? "?" : ""}: ${input}) => ${result};`;
        });
        const tag = domains[domain]?.[0]?.tag ?? domain;
        return `${docComment([`The ${tag} operations.`], "  ")}  readonly ${propertyKey(domain)}: {\n${members.join("\n")}\n  };`;
      })
      .join("\n");
  return {
    promise: `${HEADER("The domains of the Promise client: one method per operation.")}
import type { Operations } from "./types";

/** The domains of the Promise client: every method returns a Promise. */
export interface PromiseDomains {
${block("promise")}
}
`,
    effect: `${HEADER("The domains of the Effect client: one method per operation.")}
import type { Effect } from "effect";
import type { StraitError } from "../errors";
import type { Operations } from "./types";

/** The domains of the Effect client: every method returns an Effect that fails with a {@link StraitError}. */
export interface EffectDomains {
${block("effect")}
}
`,
  } as const;
};

/** The generated files, by path relative to the repository root. */
export const render = Effect.fn("render")(function* (doc: OpenApiDocument) {
  const operations = yield* parseOperations(doc);
  const domains = renderDomains(operations);
  return {
    [`${OUTPUT_DIR}/types.ts`]: renderTypes(doc, operations),
    [`${OUTPUT_DIR}/schemas.ts`]: renderSchemas(doc),
    [`${OUTPUT_DIR}/operations.ts`]: renderOperations(operations),
    [`${OUTPUT_DIR}/domains.ts`]: domains.promise,
    [`${OUTPUT_DIR}/effect-domains.ts`]: domains.effect,
  } as const;
});

const decodeSpec = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OpenApiDocument)
);

/** Reads the pinned spec from the repository root. */
export const readSpec = Effect.fn("readSpec")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(root, SPEC_PATH));
  return yield* decodeSpec(text).pipe(
    Effect.mapError((error) =>
      GenerateContractsError.make({
        code: "contracts.spec_invalid",
        message: `${SPEC_PATH} is not an OpenAPI document the generator reads: ${error.message}. Run bun run sync:contracts to pin a valid spec.`,
      })
    )
  );
});

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const doc = yield* readSpec(root);
  const files = yield* render(doc);
  if (process.argv.includes("--check")) {
    const stale = yield* Effect.filter(Object.entries(files), ([file, text]) =>
      fs.readFileString(path.join(root, file)).pipe(
        Effect.map((current) => current !== text),
        Effect.orElseSucceed(() => true)
      )
    );
    if (stale.length > 0) {
      return yield* GenerateContractsError.make({
        code: "contracts.generated_drift",
        message: `${stale.map(([file]) => file).join(", ")} differ from what contracts/openapi.json generates. Run bun run generate:contracts and commit the result.`,
      });
    }
    yield* Console.log(`${OUTPUT_DIR} matches contracts/openapi.json.`);
    return;
  }
  yield* fs.makeDirectory(path.join(root, OUTPUT_DIR), { recursive: true });
  yield* Effect.forEach(
    Object.entries(files),
    ([file, text]) => fs.writeFileString(path.join(root, file), text),
    { discard: true }
  );
  const count = yield* parseOperations(doc);
  yield* Console.log(
    `Generated ${count.length} operations and ${Object.keys(doc.components.schemas).length} schemas into ${OUTPUT_DIR}.`
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
