import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseDocument } from "yaml";
import type { Method } from "./_naming";
import { resolveAllNames, sanitizeToken } from "./_naming";
import { PRUNED_TAGS as PRUNED_TAG_SET } from "./pruned-tags";

// Defaults to production. Override with STRAIT_OPENAPI_URL to regenerate from
// a local/dev service (e.g. http://localhost:8080/reference/openapi.json) when
// production is unavailable or behind the dev branch.
const OPENAPI_SPEC_URL =
  process.env.STRAIT_OPENAPI_URL ??
  "https://api.strait.dev/reference/openapi.json";

type ParameterLocation = "cookie" | "header" | "path" | "query";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type OpenApiSchema = {
  readonly $ref?: string | undefined;
  readonly type?: string | undefined;
  readonly enum?: readonly Json[] | undefined;
  readonly oneOf?: readonly OpenApiSchema[] | undefined;
  readonly anyOf?: readonly OpenApiSchema[] | undefined;
  readonly allOf?: readonly OpenApiSchema[] | undefined;
  readonly items?: OpenApiSchema | undefined;
  readonly properties?: Readonly<Record<string, OpenApiSchema>> | undefined;
  readonly required?: readonly string[] | undefined;
  readonly nullable?: boolean | undefined;
  readonly additionalProperties?: boolean | OpenApiSchema | undefined;
};

type OpenApiMedia = {
  readonly schema?: OpenApiSchema | undefined;
};

type OpenApiRequestBody = {
  readonly $ref?: string | undefined;
  readonly content?: Readonly<Record<string, OpenApiMedia>> | undefined;
};

type OpenApiResponse = {
  readonly $ref?: string | undefined;
  readonly content?: Readonly<Record<string, OpenApiMedia>> | undefined;
};

type OpenApiParameter = {
  readonly $ref?: string | undefined;
  readonly name?: string | undefined;
  readonly in?: ParameterLocation | undefined;
  readonly required?: boolean | undefined;
  readonly schema?: OpenApiSchema | undefined;
};

type OpenApiOperation = {
  readonly tags?: readonly string[] | undefined;
  readonly summary?: string | undefined;
  readonly requestBody?: OpenApiRequestBody | undefined;
  readonly responses?: Readonly<Record<string, OpenApiResponse>> | undefined;
  readonly parameters?: readonly OpenApiParameter[] | undefined;
};

type OpenApiPathItem = Readonly<
  Partial<Record<Lowercase<Method>, OpenApiOperation>> & {
    readonly parameters?: readonly OpenApiParameter[] | undefined;
  }
>;

type OpenApiDocument = {
  readonly paths?: Readonly<Record<string, OpenApiPathItem>> | undefined;
  readonly components?: {
    readonly schemas?: Readonly<Record<string, OpenApiSchema>> | undefined;
    readonly requestBodies?:
      | Readonly<Record<string, OpenApiRequestBody>>
      | undefined;
    readonly responses?: Readonly<Record<string, OpenApiResponse>> | undefined;
    readonly parameters?:
      | Readonly<Record<string, OpenApiParameter>>
      | undefined;
  };
};

type ParsedOperation = {
  readonly id: string;
  readonly tag: string;
  readonly method: Method;
  readonly path: string;
  readonly summary?: string | undefined;
  readonly requestSchemaExpr?: string | undefined;
  readonly responseSchemaExpr?: string | undefined;
  readonly pathParamsTypeExpr: string;
  readonly queryTypeExpr: string;
  readonly headersTypeExpr: string;
  readonly pathParamNames: readonly string[];
  readonly functionName: string;
  readonly domainName: string;
  readonly domainMethodName: string;
};

const methodOrder: Record<Method, number> = {
  DELETE: 0,
  GET: 1,
  PATCH: 2,
  POST: 3,
  PUT: 4,
};

const supportedMethods = ["delete", "get", "patch", "post", "put"] as const;
const refPrefixPattern = /^#\//u;
const successStatusPattern = /^2\d\d$/u;
const leadingSummaryFieldPrefixPattern = /^,\s*/u;

const toMethod = (value: string): Method => value.toUpperCase() as Method;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const resolveRef = (doc: OpenApiDocument, ref: string): unknown => {
  const refPath = ref.replace(refPrefixPattern, "").split("/");

  let current: unknown = doc;
  for (const token of refPath) {
    if (!(isObjectRecord(current) && token in current)) {
      return;
    }

    current = current[token];
  }

  return current;
};

const unwrapRequestBody = (
  doc: OpenApiDocument,
  requestBody: OpenApiRequestBody | undefined
): OpenApiRequestBody | undefined => {
  if (!requestBody) {
    return;
  }

  if (requestBody.$ref) {
    const resolved = resolveRef(doc, requestBody.$ref);
    return isObjectRecord(resolved)
      ? (resolved as OpenApiRequestBody)
      : undefined;
  }

  return requestBody;
};

const unwrapResponse = (
  doc: OpenApiDocument,
  response: OpenApiResponse | undefined
): OpenApiResponse | undefined => {
  if (!response) {
    return;
  }

  if (response.$ref) {
    const resolved = resolveRef(doc, response.$ref);
    return isObjectRecord(resolved) ? (resolved as OpenApiResponse) : undefined;
  }

  return response;
};

const unwrapParameter = (
  doc: OpenApiDocument,
  parameter: OpenApiParameter
): OpenApiParameter | undefined => {
  if (parameter.$ref) {
    const resolved = resolveRef(doc, parameter.$ref);
    return isObjectRecord(resolved)
      ? (resolved as OpenApiParameter)
      : undefined;
  }

  return parameter;
};

const resolveSchemaObject = (
  doc: OpenApiDocument,
  schema: OpenApiSchema | undefined
): OpenApiSchema | undefined => {
  if (!schema) {
    return;
  }

  if (schema.$ref) {
    const resolved = resolveRef(doc, schema.$ref);
    return isObjectRecord(resolved) ? (resolved as OpenApiSchema) : undefined;
  }

  return schema;
};

const getJsonSchemaFromMedia = (
  content: Readonly<Record<string, OpenApiMedia>> | undefined
): OpenApiSchema | undefined => {
  if (!content) {
    return;
  }

  const jsonMedia = content["application/json"] as OpenApiMedia | undefined;
  if (jsonMedia?.schema) {
    return jsonMedia.schema;
  }

  for (const [contentType, media] of Object.entries(content)) {
    if (contentType.includes("json") && media.schema) {
      return media.schema;
    }
  }
};

const schemaExprFromRef = (ref: string): string => {
  const componentPrefix = "#/components/schemas/";
  if (ref.startsWith(componentPrefix)) {
    const schemaName = ref.slice(componentPrefix.length);
    return `Schema.suspend(() => componentSchemas[${JSON.stringify(schemaName)}] ?? Schema.Unknown)`;
  }

  return "Schema.Unknown";
};

const scalarEnumExpr = (values: readonly Json[]): string | undefined => {
  const scalarEnum = values.filter((value) => {
    const valueType = typeof value;
    return (
      valueType === "string" ||
      valueType === "number" ||
      valueType === "boolean" ||
      value === null
    );
  });

  if (scalarEnum.length === 0) {
    return;
  }

  return `Schema.Literals([${scalarEnum.map((value) => JSON.stringify(value)).join(", ")}])`;
};

const objectSchemaExpr = (
  doc: OpenApiDocument,
  schema: OpenApiSchema
): string => {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);

  if (Object.keys(properties).length > 0) {
    const fields = Object.entries(properties).map(
      ([propertyName, propertySchema]) => {
        const propertyExpr = schemaExpr(doc, propertySchema);
        // Effect 3 accepted a missing key for a required Unknown field;
        // Effect 4 does not, so such fields are emitted as optional.
        const expr =
          required.has(propertyName) && propertyExpr !== "Schema.Unknown"
            ? propertyExpr
            : `Schema.optional(${propertyExpr})`;
        return `${JSON.stringify(propertyName)}: ${expr}`;
      }
    );

    return `Schema.Struct({ ${fields.join(", ")} })`;
  }

  if (
    schema.additionalProperties &&
    typeof schema.additionalProperties === "object"
  ) {
    return `Schema.Record(Schema.String, ${schemaExpr(doc, schema.additionalProperties)})`;
  }

  return "Schema.Record(Schema.String, Schema.Unknown)";
};

const primitiveSchemaExpr = (
  baseType: string | undefined
): string | undefined => {
  switch (baseType) {
    case "array":
      return;
    case "boolean":
      return "Schema.Boolean";
    case "integer":
      return "Schema.Int";
    case "number":
      return "Schema.Number";
    case "string":
      return "Schema.String";
    default:
      return;
  }
};

const schemaExpr = (
  doc: OpenApiDocument,
  schema: OpenApiSchema | undefined
): string => {
  if (!schema) {
    return "Schema.Unknown";
  }

  if (schema.$ref) {
    return schemaExprFromRef(schema.$ref);
  }

  const unionSchemas = schema.oneOf ?? schema.anyOf;
  if (unionSchemas && unionSchemas.length > 0) {
    return `Schema.Union([${unionSchemas.map((item) => schemaExpr(doc, item)).join(", ")}])`;
  }

  if (schema.allOf && schema.allOf.length > 0) {
    return "Schema.Unknown";
  }

  const enumExpr = schema.enum ? scalarEnumExpr(schema.enum) : undefined;
  if (enumExpr) {
    return enumExpr;
  }

  let baseExpr: string;
  if (schema.type === "array") {
    baseExpr = `Schema.Array(${schemaExpr(doc, schema.items)})`;
  } else {
    const primitiveExpr = primitiveSchemaExpr(schema.type);
    if (primitiveExpr) {
      baseExpr = primitiveExpr;
    } else if (
      schema.type === "object" ||
      schema.properties ||
      schema.additionalProperties !== undefined
    ) {
      baseExpr = objectSchemaExpr(doc, schema);
    } else {
      baseExpr = "Schema.Unknown";
    }
  }

  return schema.nullable ? `Schema.NullOr(${baseExpr})` : baseExpr;
};

const toNullableTypeExpr = (
  baseExpr: string,
  nullable: boolean | undefined,
  options?: { readonly wrapUnion?: boolean }
): string => {
  if (!nullable) {
    return baseExpr;
  }

  if (options?.wrapUnion) {
    return `(${baseExpr}) | null`;
  }

  return `${baseExpr} | null`;
};

const scalarLiteralTypeExpr = (
  values: readonly Json[] | undefined
): string | undefined => {
  if (!(values && values.length > 0)) {
    return;
  }

  const literals = values
    .filter((value) => {
      const valueType = typeof value;
      return (
        valueType === "string" ||
        valueType === "number" ||
        valueType === "boolean" ||
        value === null
      );
    })
    .map((value) => JSON.stringify(value));

  if (literals.length === 0) {
    return;
  }

  return literals.join(" | ");
};

const objectTypeExprFromSchema = (
  doc: OpenApiDocument,
  schema: OpenApiSchema
): string => {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);

  if (Object.keys(properties).length > 0) {
    const fields = Object.entries(properties)
      .map(([propertyName, propertySchema]) => {
        const optionalMarker = required.has(propertyName) ? "" : "?";
        return `${JSON.stringify(propertyName)}${optionalMarker}: ${tsTypeExprFromSchema(doc, propertySchema)}`;
      })
      .join("; ");

    return `{ ${fields} }`;
  }

  if (typeof schema.additionalProperties === "object") {
    return `Record<string, ${tsTypeExprFromSchema(doc, schema.additionalProperties)}>`;
  }

  return "Record<string, unknown>";
};

const baseTypeExprFromSchema = (
  doc: OpenApiDocument,
  schema: OpenApiSchema
): string => {
  if (schema.type === "boolean") {
    return "boolean";
  }

  if (schema.type === "integer" || schema.type === "number") {
    return "number";
  }

  if (schema.type === "string") {
    return "string";
  }

  if (schema.type === "array") {
    return `Array<${tsTypeExprFromSchema(doc, schema.items)}>`;
  }

  if (
    schema.type === "object" ||
    schema.properties ||
    schema.additionalProperties !== undefined
  ) {
    return objectTypeExprFromSchema(doc, schema);
  }

  return "unknown";
};

const tsTypeExprFromSchema = (
  doc: OpenApiDocument,
  schema: OpenApiSchema | undefined
): string => {
  if (!schema) {
    return "unknown";
  }

  const resolved = resolveSchemaObject(doc, schema);
  if (!resolved) {
    return "unknown";
  }

  const literalTypeExpr = scalarLiteralTypeExpr(resolved.enum);
  if (literalTypeExpr) {
    return toNullableTypeExpr(literalTypeExpr, resolved.nullable, {
      wrapUnion: true,
    });
  }

  const unionSchemas = resolved.oneOf ?? resolved.anyOf;
  if (unionSchemas && unionSchemas.length > 0) {
    const unionTypeExpr = unionSchemas
      .map((item) => tsTypeExprFromSchema(doc, item))
      .join(" | ");
    return toNullableTypeExpr(unionTypeExpr, resolved.nullable, {
      wrapUnion: true,
    });
  }

  if (resolved.allOf && resolved.allOf.length > 0) {
    const intersectionTypeExpr = resolved.allOf
      .map((item) => tsTypeExprFromSchema(doc, item))
      .join(" & ");
    return toNullableTypeExpr(intersectionTypeExpr, resolved.nullable, {
      wrapUnion: true,
    });
  }

  return toNullableTypeExpr(
    baseTypeExprFromSchema(doc, resolved),
    resolved.nullable
  );
};

const operationIdFrom = (method: Method, path: string): string => {
  const parts = path
    .split("/")
    .filter(Boolean)
    .map((segment) => {
      if (segment.startsWith("{") && segment.endsWith("}")) {
        return `By${sanitizeToken(segment)}`;
      }

      return sanitizeToken(segment);
    });

  return `${method.toLowerCase()}${parts.join("")}`;
};

const pickRequestSchemaExpr = (
  doc: OpenApiDocument,
  operation: OpenApiOperation
): string | undefined => {
  const requestBody = unwrapRequestBody(doc, operation.requestBody);
  const schema = getJsonSchemaFromMedia(requestBody?.content);
  const resolved = resolveSchemaObject(doc, schema);

  if (!resolved) {
    return;
  }

  return schemaExpr(doc, schema);
};

const pickResponseSchemaExpr = (
  doc: OpenApiDocument,
  operation: OpenApiOperation
): string | undefined => {
  const { responses } = operation;
  if (!responses) {
    return;
  }

  const [successStatusCode] = Object.keys(responses)
    .filter((code) => successStatusPattern.test(code))
    .sort((a, b) => Number(a) - Number(b));

  if (!successStatusCode) {
    return;
  }

  const response = unwrapResponse(doc, responses[successStatusCode]);
  const schema = getJsonSchemaFromMedia(response?.content);
  const resolved = resolveSchemaObject(doc, schema);

  if (!resolved) {
    return;
  }

  return schemaExpr(doc, schema);
};

const mergeOperationParameters = (
  doc: OpenApiDocument,
  pathItem: OpenApiPathItem,
  operation: OpenApiOperation
): readonly OpenApiParameter[] => {
  const merged = new Map<string, OpenApiParameter>();
  const register = (parameter: OpenApiParameter): void => {
    const unwrapped = unwrapParameter(doc, parameter);
    if (!(unwrapped?.name && unwrapped.in)) {
      return;
    }

    const key = `${unwrapped.in}:${unwrapped.name}`;
    merged.set(key, unwrapped);
  };

  for (const parameter of pathItem.parameters ?? []) {
    register(parameter);
  }

  for (const parameter of operation.parameters ?? []) {
    register(parameter);
  }

  return [...merged.values()];
};

const renderParameterObjectType = (
  doc: OpenApiDocument,
  parameters: readonly OpenApiParameter[],
  location: Exclude<ParameterLocation, "cookie">
): { readonly typeExpr: string; readonly names: readonly string[] } => {
  const scopedParameters = parameters.filter(
    (parameter): parameter is OpenApiParameter & { readonly name: string } =>
      parameter.in === location && typeof parameter.name === "string"
  );

  if (scopedParameters.length === 0) {
    return { typeExpr: "undefined", names: [] };
  }

  const fields = scopedParameters
    .map((parameter) => {
      const required = location === "path" ? true : parameter.required === true;
      const optionalMarker = required ? "" : "?";
      const valueExpr = tsTypeExprFromSchema(doc, parameter.schema);
      return `${JSON.stringify(parameter.name)}${optionalMarker}: ${valueExpr}`;
    })
    .join("; ");

  return {
    typeExpr: `{ ${fields} }`,
    names: scopedParameters.map((parameter) => parameter.name),
  };
};

const parseOpenApiOperations = (doc: OpenApiDocument): ParsedOperation[] => {
  const drafts: Omit<
    ParsedOperation,
    "functionName" | "domainName" | "domainMethodName"
  >[] = [];

  for (const [path, pathItem] of Object.entries(doc.paths ?? {})) {
    for (const methodKey of supportedMethods) {
      const operation = pathItem[methodKey];
      if (!operation) {
        continue;
      }

      const method = toMethod(methodKey);
      const parameters = mergeOperationParameters(doc, pathItem, operation);
      const pathParams = renderParameterObjectType(doc, parameters, "path");
      const queryParams = renderParameterObjectType(doc, parameters, "query");
      const headerParams = renderParameterObjectType(doc, parameters, "header");

      drafts.push({
        id: operationIdFrom(method, path),
        tag: operation.tags?.[0] ?? "Uncategorized",
        method,
        path,
        summary: operation.summary,
        requestSchemaExpr: pickRequestSchemaExpr(doc, operation),
        responseSchemaExpr: pickResponseSchemaExpr(doc, operation),
        pathParamsTypeExpr: pathParams.typeExpr,
        queryTypeExpr: queryParams.typeExpr,
        headersTypeExpr: headerParams.typeExpr,
        pathParamNames: pathParams.names,
      });
    }
  }

  const sorted = drafts.sort((a, b) => {
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }

    if (a.method !== b.method) {
      return methodOrder[a.method] - methodOrder[b.method];
    }

    return a.id.localeCompare(b.id);
  });

  const resolved = resolveAllNames(
    sorted.map((operation) => ({
      id: operation.id,
      tag: operation.tag,
      method: operation.method,
      path: operation.path,
      pathParamNames: operation.pathParamNames,
    }))
  );

  return sorted.map((operation) => {
    const names = resolved.get(operation.id);
    return {
      ...operation,
      functionName: names?.functionName ?? operation.id,
      domainName: names?.domainName ?? operation.tag,
      domainMethodName:
        names?.domainMethodName ?? names?.functionName ?? operation.id,
    };
  });
};

const renderOperationsFile = (
  parsedOperations: readonly ParsedOperation[]
): string => {
  const operationsLiteral = parsedOperations
    .map((operation) => {
      const summaryField = operation.summary
        ? `, summary: ${JSON.stringify(operation.summary)}`
        : "";

      const tokens = [
        `id: ${JSON.stringify(operation.id)}`,
        `tag: ${JSON.stringify(operation.tag)}`,
        `method: ${JSON.stringify(operation.method)}`,
        `path: ${JSON.stringify(operation.path)}`,
        `functionName: ${JSON.stringify(operation.functionName)}`,
        `domainName: ${JSON.stringify(operation.domainName)}`,
        `domainMethodName: ${JSON.stringify(operation.domainMethodName)}`,
        `pathParamNames: ${JSON.stringify(operation.pathParamNames)}`,
      ];

      if (summaryField.length > 0) {
        tokens.push(summaryField.replace(leadingSummaryFieldPrefixPattern, ""));
      }

      return `  { ${tokens.join(", ")} },`;
    })
    .join("\n");

  return `/* eslint-disable */
// This file is generated by scripts/generate-contracts.ts

export type GeneratedOperation = {
  readonly id: string;
  readonly tag: string;
  readonly method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT";
  readonly path: string;
  readonly summary?: string | undefined;
  readonly functionName: string;
  readonly domainName: string;
  readonly domainMethodName: string;
  readonly pathParamNames: readonly string[];
};

export const generatedOperations = [
${operationsLiteral}
] as const satisfies ReadonlyArray<GeneratedOperation>;

export type GeneratedOperationId = (typeof generatedOperations)[number]["id"];
export type GeneratedOperationTag = (typeof generatedOperations)[number]["tag"];
export type GeneratedOperationFunctionName = (typeof generatedOperations)[number]["functionName"];

export type GeneratedOperationById = {
  readonly [K in GeneratedOperationId]: Extract<
    (typeof generatedOperations)[number],
    { readonly id: K }
  >;
};

export type GeneratedOperationsByTag = {
  readonly [K in GeneratedOperationTag]: ReadonlyArray<
    Extract<(typeof generatedOperations)[number], { readonly tag: K }>
  >;
};

export const generatedOperationMap = Object.fromEntries(
  generatedOperations.map((operation) => [operation.id, operation])
) as { readonly [K in GeneratedOperationId]: GeneratedOperationById[K] };

export const generatedOperationsByTag = generatedOperations.reduce(
  (acc, operation) => {
    const current = acc[operation.tag] ?? [];
    acc[operation.tag] = [...current, operation];
    return acc;
  },
  {} as Record<string, ReadonlyArray<(typeof generatedOperations)[number]>>
) as GeneratedOperationsByTag;

export const generatedOperationsByFunctionName = Object.fromEntries(
  generatedOperations.map((operation) => [operation.functionName, operation.id])
) as Readonly<Record<GeneratedOperationFunctionName, GeneratedOperationId>>;
`;
};

const renderSchemaFile = (
  doc: OpenApiDocument,
  parsedOperations: readonly ParsedOperation[]
): string => {
  const componentAssignments = Object.entries(doc.components?.schemas ?? {})
    .map(
      ([name, schema]) =>
        `componentSchemas[${JSON.stringify(name)}] = ${schemaExpr(doc, schema)};`
    )
    .join("\n");

  const operationSchemaEntries = parsedOperations
    .map((operation) => {
      const fields: string[] = [];
      if (operation.requestSchemaExpr) {
        fields.push(`request: ${operation.requestSchemaExpr}`);
      }

      if (operation.responseSchemaExpr) {
        fields.push(`response: ${operation.responseSchemaExpr}`);
      }

      if (fields.length === 0) {
        return `  ${JSON.stringify(operation.id)}: {},`;
      }

      return `  ${JSON.stringify(operation.id)}: { ${fields.join(", ")} },`;
    })
    .join("\n");

  return `/* eslint-disable */
// This file is generated by scripts/generate-contracts.ts

import { Schema } from "effect";

import type { GeneratedOperationId } from "../../contracts/_generated/contracts";

// Component schemas are typed \`any\` (as Effect 3's Schema.Schema.AnyNoContext
// was), so a $ref keeps a permissive type. PR 2 regenerates this from v2 with
// precise types.
// biome-ignore lint/suspicious/noExplicitAny: see above
type AnyCodec = Schema.Codec<any, any>;

export type GeneratedOperationSchema = {
  readonly request?: AnyCodec | undefined;
  readonly response?: AnyCodec | undefined;
};

const componentSchemas: Record<string, AnyCodec> = {};
${componentAssignments}

export const generatedOperationSchemas = {
${operationSchemaEntries}
} as const satisfies {
  readonly [K in GeneratedOperationId]: GeneratedOperationSchema;
};

type InferRequestBody<TOperationSchema extends GeneratedOperationSchema> =
  TOperationSchema extends { readonly request: infer TRequestSchema }
    ? TRequestSchema extends AnyCodec
      ? Schema.Schema.Type<TRequestSchema>
      : undefined
    : undefined;

type InferResponseBody<TOperationSchema extends GeneratedOperationSchema> =
  TOperationSchema extends { readonly response: infer TResponseSchema }
    ? TResponseSchema extends AnyCodec
      ? Schema.Schema.Type<TResponseSchema>
      : unknown
    : unknown;

export type OperationRequestBodyById = {
  readonly [K in GeneratedOperationId]: InferRequestBody<
    (typeof generatedOperationSchemas)[K]
  >;
};

export type OperationResponseBodyById = {
  readonly [K in GeneratedOperationId]: InferResponseBody<
    (typeof generatedOperationSchemas)[K]
  >;
};

export type OperationRequestBody<TOperationId extends GeneratedOperationId> =
  OperationRequestBodyById[TOperationId];

export type OperationResponseBody<TOperationId extends GeneratedOperationId> =
  OperationResponseBodyById[TOperationId];
`;
};

const renderOperationTypesFile = (
  parsedOperations: readonly ParsedOperation[]
): string => {
  const pathMap = parsedOperations
    .map(
      (operation) =>
        `  ${JSON.stringify(operation.id)}: ${operation.pathParamsTypeExpr};`
    )
    .join("\n");

  const queryMap = parsedOperations
    .map(
      (operation) =>
        `  ${JSON.stringify(operation.id)}: ${operation.queryTypeExpr};`
    )
    .join("\n");

  const headerMap = parsedOperations
    .map(
      (operation) =>
        `  ${JSON.stringify(operation.id)}: ${operation.headersTypeExpr};`
    )
    .join("\n");

  const metadataMap = parsedOperations
    .map((operation) => {
      const summaryField = operation.summary
        ? `, summary: ${JSON.stringify(operation.summary)}`
        : "";
      return `  ${JSON.stringify(operation.id)}: { functionName: ${JSON.stringify(operation.functionName)}, domainName: ${JSON.stringify(operation.domainName)}, domainMethodName: ${JSON.stringify(operation.domainMethodName)}, pathParamNames: ${JSON.stringify(operation.pathParamNames)}${summaryField} },`;
    })
    .join("\n");

  return `/* eslint-disable */
// This file is generated by scripts/generate-contracts.ts

import type { GeneratedOperationId } from "../../contracts/_generated/contracts";
import type {
  OperationRequestBodyById,
  OperationResponseBodyById,
} from "../../schema/_generated/schema";
import type {
  RunId,
  JobId,
  WorkflowId,
  WorkflowRunId,
  ProjectId,
  DeploymentId,
  EnvironmentId,
  EventSourceId,
} from "../../../ids";

/**
 * Maps known path parameter names to their branded ID types.
 * Parameters not in this map remain as \`string\`.
 */
type BrandedParamMap = {
  readonly runID: RunId;
  readonly jobID: JobId;
  readonly workflowID: WorkflowId;
  readonly workflowRunID: WorkflowRunId;
  readonly projectID: ProjectId;
  readonly deploymentID: DeploymentId;
  readonly envID: EnvironmentId;
  readonly sourceID: EventSourceId;
};

/** Converts a path params object to use branded IDs where possible. */
type BrandParams<T> = T extends undefined
  ? undefined
  : { readonly [K in keyof T]: K extends keyof BrandedParamMap ? BrandedParamMap[K] : T[K] };

export type OperationPathParamsById = {
${pathMap}
};

/**
 * Branded variant of OperationPathParamsById where known param names
 * (runID, jobID, etc.) use their branded ID types for compile-time safety.
 */
export type BrandedPathParamsById = {
  readonly [K in GeneratedOperationId]: BrandParams<OperationPathParamsById[K]>;
};

export type OperationQueryParamsById = {
${queryMap}
};

export type OperationHeaderParamsById = {
${headerMap}
};

export type OperationPathParams<TOperationId extends GeneratedOperationId> =
  OperationPathParamsById[TOperationId];

export type OperationQueryParams<TOperationId extends GeneratedOperationId> =
  OperationQueryParamsById[TOperationId];

export type OperationHeaderParams<TOperationId extends GeneratedOperationId> =
  OperationHeaderParamsById[TOperationId];

export type OperationInputById = {
  readonly [K in GeneratedOperationId]: {
    readonly pathParams: OperationPathParamsById[K];
    readonly query: OperationQueryParamsById[K];
    readonly headers: OperationHeaderParamsById[K];
    readonly body: OperationRequestBodyById[K];
    readonly response: OperationResponseBodyById[K];
  };
};

export type OperationInput<TOperationId extends GeneratedOperationId> =
  OperationInputById[TOperationId];

export const generatedOperationMetadataById = {
${metadataMap}
} as const satisfies {
  readonly [K in GeneratedOperationId]: {
    readonly functionName: string;
    readonly domainName: string;
    readonly domainMethodName: string;
    readonly pathParamNames: readonly string[];
    readonly summary?: string | undefined;
  };
};

export type GeneratedOperationMetadataById = typeof generatedOperationMetadataById;
`;
};

const scriptDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(scriptDir, "..");

const contractsDir = resolve(repoRoot, "src/internal/contracts");
const schemaDir = resolve(repoRoot, "src/internal/schema");
const typesDir = resolve(repoRoot, "src/internal/types");

mkdirSync(resolve(contractsDir, "_generated"), { recursive: true });
mkdirSync(resolve(schemaDir, "_generated"), { recursive: true });
mkdirSync(resolve(typesDir, "_generated"), { recursive: true });

// STRAIT_OPENAPI_FILE reads a local spec (for example openapi-snapshot.json)
// instead of fetching STRAIT_OPENAPI_URL.
const OPENAPI_SPEC_FILE = process.env.STRAIT_OPENAPI_FILE;
const loadSpec = async (): Promise<{ source: string; isJson: boolean }> => {
  if (OPENAPI_SPEC_FILE) {
    console.log(`Reading OpenAPI spec from ${OPENAPI_SPEC_FILE}...`);
    return {
      source: readFileSync(resolve(OPENAPI_SPEC_FILE), "utf8"),
      isJson: OPENAPI_SPEC_FILE.endsWith(".json"),
    };
  }
  console.log(`Fetching OpenAPI spec from ${OPENAPI_SPEC_URL}...`);
  const response = await fetch(OPENAPI_SPEC_URL);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch OpenAPI spec: ${response.status} ${response.statusText}`
    );
  }
  return {
    source: await response.text(),
    isJson:
      OPENAPI_SPEC_URL.endsWith(".json") ||
      (response.headers.get("content-type")?.includes("json") ?? false),
  };
};
const { source, isJson } = await loadSpec();
const openApiDocument = isJson
  ? (JSON.parse(source) as OpenApiDocument)
  : (parseDocument(source, { uniqueKeys: false }).toJS() as OpenApiDocument);
// MANUAL_PRUNE (STR-509): the orchestration-only pivot drops the Regions and
// CLI Auth domains and the managed-mode placement fields on jobs / workflow
// steps. We also exclude the admin-only DLQ/Outbox surfaces and the curated
// Workers surface from the generated customer SDK. The Strait OpenAPI spec
// still emits these surfaces today, so we strip them locally on every regen
// and emit a console warning. The shared set is also used by the contract
// validator so these intentional omissions are not flagged as drift.
const PRUNED_TAGS = PRUNED_TAG_SET;
const PRUNED_SCHEMA_FIELDS: Readonly<Record<string, readonly string[]>> = {
  CreateJobRequest: ["machine_preset", "region", "preferred_regions"],
  UpdateJobRequest: ["machine_preset", "region", "preferred_regions"],
  Job: ["machine_preset", "region", "preferred_regions"],
  JobVersion: ["machine_preset", "region", "preferred_regions"],
  WorkflowStep: ["resource_class"],
  WorkflowStepRequest: ["resource_class"],
};

type MutableSchema = {
  properties?: Record<string, unknown> | undefined;
  required?: string[] | undefined;
};

const prunePathOperations = (doc: OpenApiDocument): string[] => {
  const removed: string[] = [];
  for (const [path, pathItem] of Object.entries(doc.paths ?? {})) {
    for (const methodKey of supportedMethods) {
      const operation = pathItem[methodKey];
      const tag = operation?.tags?.[0];
      if (tag && PRUNED_TAGS.has(tag)) {
        delete (pathItem as Record<string, unknown>)[methodKey];
        removed.push(`${methodKey.toUpperCase()} ${path}`);
      }
    }
  }
  return removed;
};

const pruneSchemaFields = (
  schema: MutableSchema,
  fieldsToRemove: readonly string[],
  schemaName: string,
  removed: string[]
): void => {
  if (schema.properties) {
    for (const field of fieldsToRemove) {
      if (field in schema.properties) {
        delete schema.properties[field];
        removed.push(`${schemaName}.${field}`);
      }
    }
  }
  if (Array.isArray(schema.required)) {
    schema.required = schema.required.filter(
      (name) => !fieldsToRemove.includes(name)
    );
  }
};

const pruneComponentSchemas = (doc: OpenApiDocument): string[] => {
  const removed: string[] = [];
  const componentSchemas = (
    doc.components as { readonly schemas?: Record<string, unknown> } | undefined
  )?.schemas;
  if (!componentSchemas) {
    return removed;
  }

  for (const [schemaName, fieldsToRemove] of Object.entries(
    PRUNED_SCHEMA_FIELDS
  )) {
    const schema = componentSchemas[schemaName] as MutableSchema | undefined;
    if (schema) {
      pruneSchemaFields(schema, fieldsToRemove, schemaName, removed);
    }
  }

  const jobCreate = componentSchemas.CreateJobRequest as
    | MutableSchema
    | undefined;
  if (jobCreate?.required) {
    jobCreate.required = jobCreate.required.filter(
      (name) => name !== "endpoint_url"
    );
  }

  return removed;
};

const pruneOpenApiManagedMode = (doc: OpenApiDocument): void => {
  const removedOperations = prunePathOperations(doc);
  const removedFields = pruneComponentSchemas(doc);

  if (removedOperations.length === 0 && removedFields.length === 0) {
    return;
  }

  console.warn(
    "[STR-509 prune] removed managed-mode artifacts from upstream OpenAPI spec:"
  );
  for (const op of removedOperations) {
    console.warn(`  operation: ${op}`);
  }
  for (const field of removedFields) {
    console.warn(`  field: ${field}`);
  }

  // Strict mode (CI): fail when the prune still finds something to remove.
  // Once the upstream Strait OpenAPI ships the orchestration-only spec, the
  // prune block becomes dead code and CI catches its removal here.
  if (process.env.STRICT_OPENAPI === "1") {
    console.error(
      "[STR-509 prune] STRICT_OPENAPI=1 is set; failing because the upstream " +
        "spec still emits managed-mode artifacts. Either ship the cleaned " +
        "spec server-side or unset STRICT_OPENAPI."
    );
    process.exit(1);
  }
};

pruneOpenApiManagedMode(openApiDocument);
const operations = parseOpenApiOperations(openApiDocument);

writeFileSync(
  resolve(contractsDir, "_generated/contracts.ts"),
  renderOperationsFile(operations),
  "utf-8"
);
writeFileSync(
  resolve(schemaDir, "_generated/schema.ts"),
  renderSchemaFile(openApiDocument, operations),
  "utf-8"
);
writeFileSync(
  resolve(typesDir, "_generated/operations.ts"),
  renderOperationTypesFile(operations),
  "utf-8"
);

console.log(`Generated ${operations.length} operations plus typed metadata`);
