/**
 * `@strait/ts`: the TypeScript SDK of Strait. The client of the v2 REST API, jobs and their run context, and
 * pipelines. Every function returns a Promise and no public type names an Effect type; the same SDK in Effect
 * is `@strait/ts/effect`.
 *
 * @module
 */
/**
 * The types of the v2 REST API, generated from its OpenAPI document: `Api.Run`, `Api.Job`, `Api.Operations`, ...
 */
export type * as Api from "./client/_generated/types";
export {
  errorLink,
  SDK_ERROR_CODES,
  SERVER_ERROR_CODES,
  type StraitErrorCode,
} from "./client/error-codes";
export * from "./client/ids";
export {
  type CreateClientOptions,
  createClient,
  type FetchLike,
  type StraitClient,
} from "./client/promise";
export {
  ENDED_RUN_STATUSES,
  isRunEnded,
  RUN_STATUSES,
  type RunStatus,
} from "./client/status";
export type {
  ClientOptions,
  Page,
  PagedInput,
  RunStreamMessage,
  WaitOptions,
} from "./client/types";
export {
  StandardSchemaValidationError,
  StraitError,
  straitError,
} from "./errors";
export { defineJob } from "./job/define";
export {
  type CreateRunContextOptions,
  createRunContextFromClient,
  detachedRunContext,
  type RunContext,
  type Store,
  type StraitClientLike,
} from "./job/promise";
export type {
  EffectSchemaLike,
  JsonSchemaLike,
  SchemaAdapter,
  SchemaInput,
  SchemaType,
} from "./job/schema";
export type {
  AnyJob,
  ChunkOptions,
  Job,
  JobDefinition,
  KeyValue,
  LogLevel,
  MemorySetOptions,
  OutputOptions,
  ProgressOptions,
  RunMeta,
  SpawnOptions,
  TraceContext,
  WaitForEventOptions,
} from "./job/types";
export * from "./pipeline/index";
export * from "./register/index";
export { customSchema } from "./schema-adapters/custom";
export { isStandardSchema, standardSchema } from "./schema-adapters/standard";
export { valibotSchema } from "./schema-adapters/valibot";
export { type ZodSchemaLike, zodSchema } from "./schema-adapters/zod";
export * from "./serve";
export type {
  StandardIssue,
  StandardPathSegment,
  StandardResult,
  StandardSchemaV1,
} from "./standard-schema";
export * from "./workflow/index";
