/**
 * The part of JSON Schema that `contracts/openapi.json` uses: checking a value against a schema, and making the
 * smallest value a schema takes. A keyword this module does not know throws, so a newer contract cannot be checked
 * half.
 */
import spec from "../../contracts/openapi.json";

export type JsonSchema = Readonly<Record<string, unknown>>;

const SCHEMAS = spec.components.schemas as unknown as Readonly<
  Record<string, JsonSchema>
>;

// `contentEncoding` marks a body of bytes. Its value is a string here; the bytes are not checked.
const NOTES = new Set([
  "contentEncoding",
  "description",
  "examples",
  "readOnly",
  "title",
]);
const CHECKED = new Set([
  "$ref",
  "additionalProperties",
  "anyOf",
  "enum",
  "format",
  "items",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "properties",
  "required",
  "type",
]);

const DATE_TIME =
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/u;
const REF = "#/components/schemas/";

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A schema of the contract by its name, such as `Run`. */
export const schemaNamed = (name: string): JsonSchema => {
  const schema = SCHEMAS[name];
  if (schema === undefined) {
    throw new Error(`contracts/openapi.json has no schema ${name}`);
  }
  return schema;
};

const resolve = (schema: JsonSchema): JsonSchema =>
  typeof schema.$ref === "string"
    ? resolve(schemaNamed(schema.$ref.slice(REF.length)))
    : schema;

const typesOf = (schema: JsonSchema): readonly string[] => {
  if (schema.type === undefined) {
    return [];
  }
  const types = Array.isArray(schema.type)
    ? (schema.type as string[])
    : [schema.type as string];
  // The contract writes an empty type for any JSON value, as in `payload` of `UpdateScheduleRequest`.
  return types.includes("") ? [] : types;
};

const isOfType = (value: unknown, type: string): boolean => {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    case "integer":
      return Number.isInteger(value);
    default:
      // string, number and boolean have the names of typeof.
      return typeof value === type;
  }
};

const checkSize = (value: unknown, schema: JsonSchema, at: string) => {
  const problems: string[] = [];
  const limit = (
    size: number,
    least: string,
    most: string,
    what: string
  ): void => {
    if (typeof schema[least] === "number" && size < schema[least]) {
      problems.push(`${at}: ${what} is under ${least} ${schema[least]}`);
    }
    if (typeof schema[most] === "number" && size > schema[most]) {
      problems.push(`${at}: ${what} is over ${most} ${schema[most]}`);
    }
  };
  if (typeof value === "string") {
    limit([...value].length, "minLength", "maxLength", "the length");
    if (schema.format === "date-time" && !DATE_TIME.test(value)) {
      problems.push(`${at}: "${value}" is not a date-time`);
    }
    if (schema.format === "uri" && !URL.canParse(value)) {
      problems.push(`${at}: "${value}" is not a uri`);
    }
  } else if (typeof value === "number") {
    limit(value, "minimum", "maximum", "the value");
  } else if (Array.isArray(value)) {
    limit(value.length, "minItems", "maxItems", "the size");
  }
  return problems;
};

const checkObject = (
  value: Readonly<Record<string, unknown>>,
  schema: JsonSchema,
  at: string
): readonly string[] => {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const problems = ((schema.required ?? []) as string[])
    .filter((name) => value[name] === undefined)
    .map((name) => `${at}.${name}: is required`);
  for (const [name, item] of Object.entries(value)) {
    const known = properties[name];
    if (item === undefined) {
      continue;
    }
    if (known !== undefined) {
      problems.push(...problemsOf(item, known, `${at}.${name}`));
    } else if (schema.additionalProperties === false) {
      problems.push(`${at}.${name}: is not in the contract`);
    } else if (isRecord(schema.additionalProperties)) {
      problems.push(
        ...problemsOf(item, schema.additionalProperties, `${at}.${name}`)
      );
    }
  }
  return problems;
};

/** Every way a JSON value breaks a schema of the contract; empty when it fits. */
export const problemsOf = (
  value: unknown,
  given: JsonSchema,
  at = "$"
): readonly string[] => {
  const schema = resolve(given);
  for (const keyword of Object.keys(schema)) {
    if (!(NOTES.has(keyword) || CHECKED.has(keyword))) {
      throw new Error(
        `${at}: test/support/contract-schema.ts does not know the keyword ${keyword}. Teach it the keyword`
      );
    }
  }
  const types = typesOf(schema);
  if (types.length > 0 && !types.some((type) => isOfType(value, type))) {
    return [`${at}: ${JSON.stringify(value)} is not ${types.join(" or ")}`];
  }
  const problems: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    problems.push(
      `${at}: ${JSON.stringify(value)} is not one of ${schema.enum.join(", ")}`
    );
  }
  if (
    Array.isArray(schema.anyOf) &&
    !(schema.anyOf as JsonSchema[]).some(
      (option) => problemsOf(value, option, at).length === 0
    )
  ) {
    problems.push(`${at}: fits none of anyOf`);
  }
  problems.push(...checkSize(value, schema, at));
  if (Array.isArray(value) && isRecord(schema.items)) {
    const { items } = schema;
    problems.push(
      ...value.flatMap((item, index) =>
        problemsOf(item, items, `${at}[${index}]`)
      )
    );
  }
  if (isRecord(value)) {
    problems.push(...checkObject(value, schema, at));
  }
  return problems;
};

/** The time of every sample. */
export const SAMPLE_TIME = "2026-01-01T00:00:00Z";

const sampleString = (schema: JsonSchema): string => {
  if (schema.format === "date-time") {
    return SAMPLE_TIME;
  }
  if (schema.format === "uri") {
    return "https://example.com/";
  }
  return "x".repeat(Math.max(1, Number(schema.minLength ?? 1)));
};

/** The smallest value a schema takes: its required fields only. */
export const sampleOf = (given: JsonSchema): unknown => {
  const schema = resolve(given);
  if (Array.isArray(schema.enum)) {
    return schema.enum[0];
  }
  if (Array.isArray(schema.anyOf)) {
    return sampleOf(schema.anyOf[0] as JsonSchema);
  }
  const [type] = typesOf(schema);
  switch (type) {
    case "string":
      return sampleString(schema);
    case "integer":
    case "number":
      return Number(schema.minimum ?? 1);
    case "boolean":
      return false;
    case "array":
      return Array.from({ length: Number(schema.minItems ?? 0) }, () =>
        sampleOf(schema.items as JsonSchema)
      );
    case "object": {
      const properties = (schema.properties ?? {}) as Record<
        string,
        JsonSchema
      >;
      return Object.fromEntries(
        ((schema.required ?? []) as string[]).map((name) => [
          name,
          sampleOf(properties[name] ?? {}),
        ])
      );
    }
    case "null":
      return null;
    default:
      // A schema without a type takes any JSON value.
      return { any: true };
  }
};

/** A sample of a schema of the contract by name, with fields of the test over it. */
export const sample = (
  name: string,
  over: Readonly<Record<string, unknown>> = {}
): Readonly<Record<string, unknown>> => ({
  ...(sampleOf(schemaNamed(name)) as Record<string, unknown>),
  ...over,
});
