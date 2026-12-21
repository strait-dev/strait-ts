/**
 * `@strait/ts`: the TypeScript SDK of Strait. The client of the v2 REST API, jobs and their run context, and
 * pipelines.
 *
 * @module
 */
/**
 * The types of the v2 REST API, generated from its OpenAPI document: `Api.Run`, `Api.Job`, `Api.Operations`, ...
 */
export type * as Api from "./client/_generated/types";
export type { ClientOptions } from "./client/config";
export {
  errorLink,
  SDK_ERROR_CODES,
  SERVER_ERROR_CODES,
  StraitError,
  type StraitErrorCode,
  straitError,
} from "./client/errors";
export * from "./client/ids";
export {
  type CreateClientOptions,
  createClient,
  type FetchLike,
  type StraitClient,
} from "./client/promise";
export type { RunStreamMessage } from "./client/sse";
export {
  ENDED_RUN_STATUSES,
  isRunEnded,
  RUN_STATUSES,
  type RunStatus,
} from "./client/status";
export type { Page, PagedInput } from "./composition/paginate";
export type { WaitOptions } from "./composition/wait";
export type {
  ChunkOptions,
  KeyValue,
  LogLevel,
  MemorySetOptions,
  OutputOptions,
  ProgressOptions,
  RunMeta,
  SpawnOptions,
  TraceContext,
  WaitForEventOptions,
} from "./job/context";
export { defineJob } from "./job/define";
export type { AnyJob, Job, JobDefinition, JobOutcome } from "./job/job";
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
  StandardIssue,
  StandardResult,
  StandardSchemaLike,
} from "./job/schema";
export * from "./pipeline/index";
export * from "./schema-adapters/index";
export * from "./serve";
