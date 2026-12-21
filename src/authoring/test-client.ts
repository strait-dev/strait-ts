import type { RunContext } from "./job";
import type { RunContextClient } from "./run-context";
import { createRunContext } from "./run-context";

/**
 * In-memory record of all run-lifecycle events captured during testing.
 *
 * Inspect after calling `job.run(payload, ctx)` to verify which
 * checkpoints, logs, tool calls, etc. were emitted.
 */
export type TestRunRecord = {
  readonly checkpoints: Record<string, unknown>[];
  readonly logs: {
    level: string;
    message: string;
    data?: Record<string, unknown> | undefined;
  }[];
  readonly usageReports: {
    provider: string;
    model: string;
    promptTokens?: number | undefined;
    completionTokens?: number | undefined;
    totalTokens?: number | undefined;
    costMicrousd?: number | undefined;
  }[];
  readonly toolCalls: {
    toolName: string;
    input?: Record<string, unknown> | undefined;
    output?: Record<string, unknown> | undefined;
    durationMs?: number | undefined;
    status?: string | undefined;
  }[];
  readonly outputs: { key: string; value: Record<string, unknown> }[];
  readonly progressUpdates: { percent: number; message?: string | undefined }[];
  readonly stateStore: Map<string, unknown>;
  readonly memoryStore: Map<
    string,
    { value: unknown; ttlSecs?: number | undefined }
  >;
  readonly streamChunks: {
    chunk: string;
    streamId?: string | undefined;
    done?: boolean | undefined;
  }[];
  heartbeats: number;
  readonly spawns: {
    jobSlug: string;
    projectId: string;
    payload?: Record<string, unknown> | undefined;
  }[];
  readonly events: {
    eventKey: string;
    timeoutSecs?: number | undefined;
    notifyUrl?: string | undefined;
  }[];
  readonly annotations: Record<string, string>[];
  readonly continuations: { payload?: Record<string, unknown> | undefined }[];
  completed: boolean;
  failed: boolean;
  failError?: string | undefined;
  result?: Record<string, unknown> | undefined;
};

/**
 * Creates a test-only {@link RunContext} with an in-memory
 * {@link TestRunRecord} for assertions.
 *
 * @param runId - Run identifier for the test context (defaults to `"test-run"`).
 * @param options - Optional attempt number and abort signal.
 * @returns An object containing the context and its captured record.
 *
 * @example
 * ```ts
 * const { ctx, record } = createTestContext();
 * await myJob.run({ sku: "ABC" }, ctx);
 * expect(record.logs).toHaveLength(1);
 * ```
 */
export const createTestContext = (
  runId = "test-run",
  options?: { attempt?: number | undefined; signal?: AbortSignal | undefined }
): { ctx: RunContext; record: TestRunRecord } => {
  const record: TestRunRecord = {
    checkpoints: [],
    logs: [],
    usageReports: [],
    toolCalls: [],
    outputs: [],
    progressUpdates: [],
    stateStore: new Map(),
    memoryStore: new Map(),
    streamChunks: [],
    heartbeats: 0,
    spawns: [],
    events: [],
    annotations: [],
    continuations: [],
    completed: false,
    failed: false,
  };

  const mockClient: RunContextClient = {
    checkpointRun: ({ body }) => {
      record.checkpoints.push(body.state);
      return Promise.resolve();
    },
    heartbeatRun: () => {
      record.heartbeats += 1;
      return Promise.resolve();
    },
    progressRun: ({ body }) => {
      record.progressUpdates.push({
        percent: body.percent,
        message: body.message,
      });
      return Promise.resolve();
    },
    logRun: ({ body }) => {
      record.logs.push({
        level: body.level,
        message: body.message,
        data: body.data,
      });
      return Promise.resolve();
    },
    usageRun: ({ body }) => {
      record.usageReports.push({
        provider: body.provider,
        model: body.model,
        promptTokens: body.prompt_tokens,
        completionTokens: body.completion_tokens,
        totalTokens: body.total_tokens,
        costMicrousd: body.cost_microusd,
      });
      return Promise.resolve();
    },
    toolCallRun: ({ body }) => {
      record.toolCalls.push({
        toolName: body.tool_name,
        input: body.input,
        output: body.output,
        durationMs: body.duration_ms,
        status: body.status,
      });
      return Promise.resolve();
    },
    outputRun: ({ body }) => {
      record.outputs.push({ key: body.key, value: body.value });
      return Promise.resolve();
    },
    waitForEventRun: ({ body }) => {
      record.events.push({
        eventKey: body.event_key,
        timeoutSecs: body.timeout_secs,
        notifyUrl: body.notify_url,
      });
      return Promise.resolve({
        status: "waiting",
        eventKey: body.event_key,
        triggerId: "trigger_test",
        expiresAt: new Date(
          Date.now() + (body.timeout_secs ?? 300) * 1000
        ).toISOString(),
      });
    },
    spawnRun: ({ body }) => {
      record.spawns.push({
        jobSlug: body.job_slug,
        projectId: body.project_id,
        payload: body.payload,
      });
      return Promise.resolve({ id: `spawn_${record.spawns.length}` });
    },
    continueRun: ({ body }) => {
      record.continuations.push({
        payload: body?.payload as Record<string, unknown> | undefined,
      });
      return Promise.resolve({
        id: `continue_${record.continuations.length}`,
      });
    },
    annotateRun: ({ body }) => {
      record.annotations.push(body.annotations);
      return Promise.resolve();
    },
    completeRun: ({ body }) => {
      record.completed = true;
      record.result = body?.result as Record<string, unknown> | undefined;
      return Promise.resolve();
    },
    failRun: ({ body }) => {
      record.failed = true;
      record.failError = body.error;
      return Promise.resolve();
    },
    stateRun: ({ body }) => {
      record.stateStore.set(body.key, body.value);
      return Promise.resolve();
    },
    getStateByRunId: () =>
      Promise.resolve(
        Array.from(record.stateStore.entries()).map(([key, value]) => ({
          state_key: key,
          value,
          updated_at: new Date().toISOString(),
        }))
      ),
    getStateByRunIdAndKey: ({ pathParams }) =>
      Promise.resolve(
        record.stateStore.has(pathParams.key)
          ? { value: record.stateStore.get(pathParams.key) }
          : null
      ),
    deleteState: ({ pathParams }) => {
      record.stateStore.delete(pathParams.key);
      return Promise.resolve();
    },
    memoryRun: ({ pathParams, body }) => {
      record.memoryStore.set(pathParams.key, {
        value: body.value,
        ttlSecs: body.ttl_secs,
      });
      return Promise.resolve();
    },
    getMemory: () =>
      Promise.resolve(
        Array.from(record.memoryStore.entries()).map(([key, entry]) => ({
          memory_key: key,
          value: entry.value,
          updated_at: new Date().toISOString(),
        }))
      ),
    getMemoryByRunIdAndKey: ({ pathParams }) =>
      Promise.resolve(
        record.memoryStore.has(pathParams.key)
          ? { value: record.memoryStore.get(pathParams.key)?.value }
          : null
      ),
    deleteMemory: ({ pathParams }) => {
      record.memoryStore.delete(pathParams.key);
      return Promise.resolve();
    },
    streamRun: ({ body }) => {
      record.streamChunks.push({
        chunk: body.chunk,
        streamId: body.stream_id,
        done: body.done,
      });
      return Promise.resolve();
    },
  };

  return {
    ctx: createRunContext(mockClient, runId, {
      attempt: options?.attempt,
      signal: options?.signal,
    }),
    record,
  };
};
