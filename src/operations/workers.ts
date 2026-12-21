/**
 * Hand-written WorkersService for the orchestration-only API surface
 * (STR-509). Wraps `WorkerService` REST endpoints exposed by the Strait
 * server, using the same {@link request} primitive as generated operations
 * so retry, timeout, auth, and error mapping are inherited.
 *
 * @module
 */
import type { Effect } from "effect";
import { Schema } from "effect";

import type { StraitSdkError } from "../errors";
import { request } from "../internal/http/client";
import type { StraitRuntimeTag } from "../runtime";

/**
 * A worker registered with the Strait control plane via the gRPC bidi
 * stream. Mirrors the server's `Worker` protobuf message but shaped for
 * the JSON REST envelope.
 */
export const WorkerSchema = Schema.Struct({
  id: Schema.String,
  project_id: Schema.optional(Schema.String),
  hostname: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  queues: Schema.optional(Schema.Array(Schema.String)),
  concurrency: Schema.optional(Schema.Number),
  status: Schema.optional(Schema.String),
  connected_at: Schema.optional(Schema.String),
  last_heartbeat_at: Schema.optional(Schema.String),
  disconnected_at: Schema.optional(Schema.String),
  in_flight_tasks: Schema.optional(Schema.Number),
});

export type Worker = Schema.Schema.Type<typeof WorkerSchema>;

/**
 * A task currently or recently dispatched to a worker.
 */
export const WorkerTaskSchema = Schema.Struct({
  id: Schema.String,
  worker_id: Schema.String,
  run_id: Schema.String,
  job_slug: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  assigned_at: Schema.optional(Schema.String),
  completed_at: Schema.optional(Schema.String),
});

export type WorkerTask = Schema.Schema.Type<typeof WorkerTaskSchema>;

export const WorkersListResponseSchema = Schema.Struct({
  items: Schema.Array(WorkerSchema),
  next_cursor: Schema.optional(Schema.String),
});

export type WorkersListResponse = Schema.Schema.Type<
  typeof WorkersListResponseSchema
>;

export const WorkerTasksListResponseSchema = Schema.Struct({
  items: Schema.Array(WorkerTaskSchema),
  next_cursor: Schema.optional(Schema.String),
});

export type WorkerTasksListResponse = Schema.Schema.Type<
  typeof WorkerTasksListResponseSchema
>;

// The server's force-disconnect endpoint (DELETE /v1/workers/{workerID})
// responds with a free-form string map (e.g. { id, disconnected_at }), so we
// model it as an open record of strings rather than a fixed shape.
export const WorkerDisconnectResponseSchema = Schema.Record(
  Schema.String,
  Schema.String
);

export type WorkerDisconnectResponse = Schema.Schema.Type<
  typeof WorkerDisconnectResponseSchema
>;

/** Optional pagination/filter arguments accepted by `list`. */
export type ListWorkersInput = {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly queue?: string | undefined;
  readonly status?: string | undefined;
};

/** Path-parameter input shared by `get`, `disconnect`, and `listTasks`. */
export type WorkerIdInput = {
  readonly workerId: string;
};

/** Pagination arguments for `listTasks`. */
export type ListWorkerTasksInput = WorkerIdInput & {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  readonly status?: string | undefined;
};

const buildListQuery = (
  input?: ListWorkersInput
): Readonly<Record<string, string | number | undefined>> | undefined => {
  if (!input) {
    return;
  }
  return {
    cursor: input.cursor,
    limit: input.limit,
    queue: input.queue,
    status: input.status,
  };
};

const buildTasksQuery = (
  input: ListWorkerTasksInput
): Readonly<Record<string, string | number | undefined>> => ({
  cursor: input.cursor,
  limit: input.limit,
  status: input.status,
});

/**
 * Effect surface for the WorkersService. Each call returns an
 * `Effect<A, StraitSdkError, StraitRuntimeTag>` so callers can compose
 * with the rest of the SDK's Effect surface.
 */
export const WorkersServiceEffect = {
  list: (
    input?: ListWorkersInput
  ): Effect.Effect<WorkersListResponse, StraitSdkError, StraitRuntimeTag> =>
    request<unknown, WorkersListResponse>({
      method: "GET",
      path: "/v1/workers",
      query: buildListQuery(input),
      responseSchema: WorkersListResponseSchema,
    }),

  get: (
    input: WorkerIdInput
  ): Effect.Effect<Worker, StraitSdkError, StraitRuntimeTag> =>
    request<unknown, Worker>({
      method: "GET",
      path: `/v1/workers/${encodeURIComponent(input.workerId)}`,
      responseSchema: WorkerSchema,
    }),

  disconnect: (
    input: WorkerIdInput
  ): Effect.Effect<
    WorkerDisconnectResponse,
    StraitSdkError,
    StraitRuntimeTag
  > =>
    request<unknown, WorkerDisconnectResponse>({
      method: "DELETE",
      path: `/v1/workers/${encodeURIComponent(input.workerId)}`,
      responseSchema: WorkerDisconnectResponseSchema,
    }),

  listTasks: (
    input: ListWorkerTasksInput
  ): Effect.Effect<WorkerTasksListResponse, StraitSdkError, StraitRuntimeTag> =>
    request<unknown, WorkerTasksListResponse>({
      method: "GET",
      path: `/v1/workers/${encodeURIComponent(input.workerId)}/tasks`,
      query: buildTasksQuery(input),
      responseSchema: WorkerTasksListResponseSchema,
    }),
} as const;

/** Promise surface (resolved at client-bind time, not exported standalone). */
export type WorkersServicePromise = {
  readonly list: (input?: ListWorkersInput) => Promise<WorkersListResponse>;
  /** Auto-paginating variant of {@link list}; yields every worker across pages. */
  readonly listAll: (input?: ListWorkersInput) => AsyncGenerator<Worker>;
  readonly get: (input: WorkerIdInput) => Promise<Worker>;
  readonly disconnect: (
    input: WorkerIdInput
  ) => Promise<WorkerDisconnectResponse>;
  readonly listTasks: (
    input: ListWorkerTasksInput
  ) => Promise<WorkerTasksListResponse>;
};

/** Effect surface type alias for symmetry with {@link WorkersServicePromise}. */
export type WorkersServiceEffect = typeof WorkersServiceEffect;
