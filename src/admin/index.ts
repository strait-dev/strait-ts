/**
 * `@strait/ts/admin` — opt-in administrative surface for the Strait
 * dead-letter queue (DLQ).
 *
 * These operations are intentionally excluded from the default customer SDK
 * (they are operator/admin-only). Import this subpath and create a dedicated
 * admin client to use them:
 *
 * ```ts
 * import { createAdminClient } from "@strait/ts/admin";
 *
 * const admin = createAdminClient({ baseUrl, auth: { type: "apiKey", token } });
 * const dead = await admin.dlq.list({ masked: true });
 * await admin.dlq.replay({ runId: "run_123" });
 * ```
 *
 * @module
 */
import { Effect, Result, Schema } from "effect";

import type { StraitClientConfigInput } from "../config";
import type { StraitSdkError, ValidationError } from "../errors";
import { request } from "../internal/http/client";
import type { FetchLike, StraitRuntimeTag } from "../runtime";
import { provideRuntime } from "../runtime";

/** Paginated envelope returned by the admin list endpoints. */
export const AdminListResponseSchema = Schema.Struct({
  data: Schema.optional(Schema.Array(Schema.Unknown)),
  items: Schema.optional(Schema.Array(Schema.Unknown)),
  has_more: Schema.optional(Schema.Boolean),
  next_cursor: Schema.optional(Schema.String),
});
export type AdminListResponse = Schema.Schema.Type<
  typeof AdminListResponseSchema
>;

/** Acknowledgement returned by purge/unmask/retry endpoints. */
export const AdminAckResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  run_id: Schema.optional(Schema.String),
});
export type AdminAckResponse = Schema.Schema.Type<
  typeof AdminAckResponseSchema
>;

/** Loosely-typed JSON record for the replayed run. */
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown);
export type AdminRecord = Schema.Schema.Type<typeof JsonRecordSchema>;

export type ListDlqInput = {
  readonly jobId?: string | undefined;
  readonly masked?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
};
export type RunIdInput = { readonly runId: string };

const enc = encodeURIComponent;

/**
 * Effect surface for the admin endpoints. Each call returns an
 * `Effect<A, StraitSdkError, StraitRuntimeTag>` for composition with the rest
 * of the SDK's Effect surface; {@link createAdminClient} binds these to a
 * runtime and exposes Promise-flavoured methods.
 */
export const AdminServiceEffect = {
  dlq: {
    list: (
      input?: ListDlqInput
    ): Effect.Effect<AdminListResponse, StraitSdkError, StraitRuntimeTag> =>
      request<unknown, AdminListResponse>({
        method: "GET",
        path: "/v1/admin/dlq",
        query: {
          job_id: input?.jobId,
          masked: input?.masked,
          limit: input?.limit,
          cursor: input?.cursor,
        },
        responseSchema: AdminListResponseSchema,
      }),
    purge: (
      input: RunIdInput
    ): Effect.Effect<AdminAckResponse, StraitSdkError, StraitRuntimeTag> =>
      request<unknown, AdminAckResponse>({
        method: "POST",
        path: `/v1/admin/dlq/${enc(input.runId)}/purge`,
        responseSchema: AdminAckResponseSchema,
      }),
    replay: (
      input: RunIdInput
    ): Effect.Effect<AdminRecord, StraitSdkError, StraitRuntimeTag> =>
      request<unknown, AdminRecord>({
        method: "POST",
        path: `/v1/admin/dlq/${enc(input.runId)}/replay`,
        responseSchema: JsonRecordSchema,
      }),
    unmask: (
      input: RunIdInput
    ): Effect.Effect<AdminAckResponse, StraitSdkError, StraitRuntimeTag> =>
      request<unknown, AdminAckResponse>({
        method: "POST",
        path: `/v1/admin/dlq/${enc(input.runId)}/unmask`,
        responseSchema: AdminAckResponseSchema,
      }),
  },
} as const;

const runPromiseUnwrapped = <A, E>(
  effect: Effect.Effect<A, E, never>
): Promise<A> =>
  Effect.runPromise(Effect.result(effect)).then((result) =>
    Result.isFailure(result) ? Promise.reject(result.failure) : result.success
  );

/** Promise-flavoured admin client returned by {@link createAdminClient}. */
export type AdminClient = {
  readonly dlq: {
    readonly list: (input?: ListDlqInput) => Promise<AdminListResponse>;
    readonly purge: (input: RunIdInput) => Promise<AdminAckResponse>;
    readonly replay: (input: RunIdInput) => Promise<AdminRecord>;
    readonly unmask: (input: RunIdInput) => Promise<AdminAckResponse>;
  };
};

/**
 * Creates a Promise-flavoured admin client bound to its own runtime. Keeps
 * the admin surface out of the default {@link createClient} so it is strictly
 * opt-in.
 */
export const createAdminClient = (
  input: StraitClientConfigInput,
  options?: { readonly fetch?: FetchLike | undefined }
): AdminClient => {
  const run = <A>(
    effect: Effect.Effect<A, StraitSdkError, StraitRuntimeTag>
  ): Promise<A> =>
    runPromiseUnwrapped<A, StraitSdkError | ValidationError>(
      provideRuntime(effect, input, { fetch: options?.fetch })
    );

  return {
    dlq: {
      list: (i) => run(AdminServiceEffect.dlq.list(i)),
      purge: (i) => run(AdminServiceEffect.dlq.purge(i)),
      replay: (i) => run(AdminServiceEffect.dlq.replay(i)),
      unmask: (i) => run(AdminServiceEffect.dlq.unmask(i)),
    },
  };
};
