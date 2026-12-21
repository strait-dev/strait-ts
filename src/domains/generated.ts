import type { Schema } from "effect";
import { Effect } from "effect";
import type { StraitSdkError } from "../errors";
import { ValidationError } from "../errors";
import type {
  GeneratedOperation,
  GeneratedOperationId,
} from "../internal/contracts/_generated/contracts";
import {
  generatedOperationMap,
  generatedOperations,
  generatedOperationsByTag,
} from "../internal/contracts/_generated/contracts";
import { request } from "../internal/http/client";
import type {
  OperationRequestBodyById,
  OperationResponseBodyById,
} from "../internal/schema/_generated/schema";
import { generatedOperationSchemas } from "../internal/schema/_generated/schema";
import type {
  OperationHeaderParamsById,
  OperationPathParamsById,
  OperationQueryParamsById,
} from "../internal/types/_generated/operations";
import type { StraitRuntimeTag } from "../runtime";

/** Map of path template tokens to their replacement values. */
export type PathParams = Readonly<Record<string, number | string>>;

/** Map of query parameter names to their scalar values. */
export type QueryParams = Readonly<
  Record<string, boolean | number | string | null | undefined>
>;

/**
 * Per-call input bag for a generated API operation.
 *
 * Callers may override path parameters, query parameters, headers,
 * request/response schemas, and the abort signal on each call.
 */
export type OperationInput<ReqBody = unknown, RespBody = unknown> = {
  readonly pathParams?: PathParams | undefined;
  readonly query?: QueryParams | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly body?: ReqBody | undefined;
  readonly successStatus?: readonly number[] | undefined;
  readonly requestSchema?: Schema.Codec<ReqBody, unknown> | undefined;
  readonly responseSchema?: Schema.Codec<RespBody, unknown> | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
};

type MaybeRequiredField<TKey extends string, TValue> = [TValue] extends [
  undefined,
]
  ? { readonly [K in TKey]?: never }
  : { readonly [K in TKey]: TValue };

type MaybeOptionalField<TKey extends string, TValue> = [TValue] extends [
  undefined,
]
  ? { readonly [K in TKey]?: never }
  : { readonly [K in TKey]?: TValue };

/**
 * Strictly-typed input for a specific operation, requiring only the
 * fields that operation actually needs (path params, query, headers, body).
 */
export type StrictOperationInput<TId extends GeneratedOperationId> =
  MaybeRequiredField<"pathParams", OperationPathParamsById[TId]> &
    MaybeOptionalField<"query", OperationQueryParamsById[TId]> &
    MaybeOptionalField<"headers", OperationHeaderParamsById[TId]> &
    MaybeOptionalField<"body", OperationRequestBodyById[TId]> & {
      readonly successStatus?: readonly number[] | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly timeoutMs?: number | undefined;
    };

/**
 * Map of every operation ID to its strictly-typed function signature.
 *
 * Unlike the generic {@link OperationInput}, this enforces exact field
 * types for path params, query, headers, and body per operation.
 */
export type StrictOperationMap = {
  readonly [TId in GeneratedOperationId]: (
    input: StrictOperationInput<TId>
  ) => OperationEffect<OperationResponseBodyById[TId]>;
};

/** Effect type returned by every generated operation. */
export type OperationEffect<RespBody> = Effect.Effect<
  RespBody,
  StraitSdkError,
  StraitRuntimeTag
>;

/** Type-safe cast for Object.fromEntries where the key type is known. */
const typedFromEntries = <K extends string, V>(
  entries: Iterable<readonly [K, V]>
): Readonly<Record<K, V>> =>
  Object.fromEntries(entries) as Readonly<Record<K, V>>;

const lookupSchema = <T>(
  schemas: Record<string, unknown> | undefined,
  key: string
): Schema.Codec<T, unknown> | undefined =>
  schemas && key in schemas
    ? (schemas[key] as Schema.Codec<T, unknown>)
    : undefined;

const pathTokenRegex = /\{(?<token>[^}]+)\}/gu;
const whitespacePattern = /\s+/u;

const resolvePath = (
  template: string,
  pathParams?: PathParams
): Effect.Effect<string, ValidationError, never> =>
  Effect.try({
    try: () =>
      template.replace(pathTokenRegex, (_, token: string) => {
        const value = pathParams?.[token];

        if (value === undefined) {
          throw new ValidationError({
            message: `missing path parameter: ${token}`,
          });
        }

        return encodeURIComponent(String(value));
      }),
    catch: (cause) => {
      if (cause instanceof ValidationError) {
        return cause;
      }

      return new ValidationError({
        message: "failed to resolve path parameters",
        issues: [String(cause)],
      });
    },
  }).pipe(Effect.withSpan("Operation.resolvePath"));

const invokeOperation = <ReqBody = unknown, RespBody = unknown>(
  operation: GeneratedOperation,
  input?: OperationInput<ReqBody, RespBody>
): OperationEffect<RespBody> =>
  Effect.flatMap(
    resolvePath(operation.path, input?.pathParams),
    (resolvedPath) => {
      const generatedSchemas =
        generatedOperationSchemas[
          operation.id as keyof typeof generatedOperationSchemas
        ];

      const generatedRequestSchema = lookupSchema<ReqBody>(
        generatedSchemas as Record<string, unknown> | undefined,
        "request"
      );
      const generatedResponseSchema = lookupSchema<RespBody>(
        generatedSchemas as Record<string, unknown> | undefined,
        "response"
      );

      return request<ReqBody, RespBody>({
        method: operation.method,
        path: resolvedPath,
        query: input?.query,
        headers: input?.headers,
        body: input?.body,
        successStatus: input?.successStatus,
        requestSchema: input?.requestSchema ?? generatedRequestSchema,
        responseSchema: input?.responseSchema ?? generatedResponseSchema,
        signal: input?.signal,
        timeoutMs: input?.timeoutMs,
      }).pipe(
        Effect.withSpan(`Operation.${operation.id}`, {
          attributes: { method: operation.method, path: operation.path },
        })
      );
    }
  );

/**
 * Flat map of every generated operation keyed by operation ID.
 *
 * Each entry is a function that accepts an optional {@link OperationInput}
 * and returns an {@link OperationEffect}.
 */
type OperationFn = <ReqBody = unknown, RespBody = unknown>(
  input?: OperationInput<ReqBody, RespBody>
) => OperationEffect<RespBody>;

export const operations: Readonly<Record<string, OperationFn>> =
  typedFromEntries(
    generatedOperations.map(
      (operation) =>
        [
          operation.id,
          (<ReqBody = unknown, RespBody = unknown>(
            input?: OperationInput<ReqBody, RespBody>
          ) =>
            invokeOperation<ReqBody, RespBody>(
              operation,
              input
            )) as OperationFn,
        ] as const
    )
  );

/**
 * Strictly-typed view of {@link operations} where each operation enforces
 * its exact input/output types from the generated OpenAPI spec.
 *
 * Use this when you need compile-time validation of path params, query
 * params, headers, and body per operation.
 */
export const strictOperations = operations as unknown as StrictOperationMap;

const toDomainName = (tag: string): string => {
  const [head, ...tail] = tag
    .replaceAll(/[^a-zA-Z0-9]+/gu, " ")
    .trim()
    .split(whitespacePattern)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));

  return `${head?.charAt(0).toLowerCase() ?? ""}${head?.slice(1) ?? ""}${tail.join("")}`;
};

/**
 * Operations grouped by API domain, keyed by the contract's `domainName`
 * (e.g. `"sdk"`, `"jobs"`) with each inner method keyed by `domainMethodName`
 * (e.g. `domains.sdk.checkpointRun`, `domains.jobs.list`).
 */
export const domains: Readonly<Record<string, Record<string, OperationFn>>> =
  typedFromEntries(
    Object.entries(generatedOperationsByTag).map(([tag, items]) => {
      const entries = typedFromEntries(
        items.map(
          (operation) =>
            [
              operation.domainMethodName,
              (<ReqBody = unknown, RespBody = unknown>(
                input?: OperationInput<ReqBody, RespBody>
              ) =>
                invokeOperation<ReqBody, RespBody>(
                  operation,
                  input
                )) as OperationFn,
            ] as const
        )
      );

      const domainName = items[0]?.domainName ?? toDomainName(tag);
      return [domainName, entries] as const;
    })
  );

/**
 * Looks up a generated operation definition by its ID.
 *
 * Returns `undefined` when no operation matches the given ID.
 */
export const getOperation = (
  operationId: string
): GeneratedOperation | undefined =>
  operationId in generatedOperationMap
    ? generatedOperationMap[operationId as keyof typeof generatedOperationMap]
    : undefined;
