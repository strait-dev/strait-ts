import { assertHttpsUrl } from "../internal/url/validate";
import type { RunContext } from "./job";

/**
 * Low-level SDK client contract required to construct a {@link RunContext}.
 *
 * Each method maps to one of the SDK run-lifecycle endpoints (checkpoint,
 * heartbeat, progress, log, usage, etc.).
 */
export type RunContextClient = {
  readonly checkpointRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly state: Record<string, unknown>;
      readonly source?: string | undefined;
    };
  }) => Promise<unknown>;
  readonly heartbeatRun: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly progressRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly percent: number;
      readonly message?: string | undefined;
    };
  }) => Promise<unknown>;
  readonly logRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly level: string;
      readonly message: string;
      readonly data?: Record<string, unknown> | undefined;
    };
  }) => Promise<unknown>;
  readonly usageRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly provider: string;
      readonly model: string;
      readonly prompt_tokens?: number | undefined;
      readonly completion_tokens?: number | undefined;
      readonly total_tokens?: number | undefined;
      readonly cost_microusd?: number | undefined;
    };
  }) => Promise<unknown>;
  readonly toolCallRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly tool_name: string;
      readonly input?: Record<string, unknown> | undefined;
      readonly output?: Record<string, unknown> | undefined;
      readonly duration_ms?: number | undefined;
      readonly status?: string | undefined;
    };
  }) => Promise<unknown>;
  readonly outputRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly key: string;
      readonly value: Record<string, unknown>;
      readonly schema?: Record<string, unknown> | undefined;
    };
  }) => Promise<unknown>;
  readonly waitForEventRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly event_key: string;
      readonly timeout_secs?: number | undefined;
      readonly notify_url?: string | undefined;
    };
  }) => Promise<unknown>;
  readonly spawnRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly job_slug: string;
      readonly project_id: string;
      readonly payload?: Record<string, unknown> | undefined;
      readonly priority?: number | undefined;
    };
  }) => Promise<unknown>;
  readonly continueRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body?:
      | { readonly payload?: Record<string, unknown> | undefined }
      | undefined;
  }) => Promise<unknown>;
  readonly annotateRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: { readonly annotations: Record<string, string> };
  }) => Promise<unknown>;
  readonly completeRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body?:
      | { readonly result?: Record<string, unknown> | undefined }
      | undefined;
  }) => Promise<unknown>;
  readonly failRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: { readonly error: string };
  }) => Promise<unknown>;

  // KV state store (STR-10)
  readonly stateRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: { readonly key: string; readonly value: unknown };
  }) => Promise<unknown>;
  readonly getStateByRunId: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly getStateByRunIdAndKey: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
  readonly deleteState: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;

  // Job-scoped memory (STR-401)
  readonly memoryRun: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
    readonly body: {
      readonly value: unknown;
      readonly ttl_secs?: number | undefined;
    };
  }) => Promise<unknown>;
  readonly getMemory: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly getMemoryByRunIdAndKey: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
  readonly deleteMemory: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;

  // LLM streaming (STR-11)
  readonly streamRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: {
      readonly chunk: string;
      readonly stream_id?: string | undefined;
      readonly done?: boolean | undefined;
    };
  }) => Promise<unknown>;
};

/** Options for constructing a {@link RunContext}. */
export type CreateRunContextOptions = {
  readonly attempt?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Server-injected secrets for this run (from `X-Secret-*` headers). */
  readonly secrets?: Readonly<Record<string, string>> | undefined;
  /** Previous attempt's error message (from `X-Previous-Error`). */
  readonly previousError?: string | undefined;
  /** Last saved checkpoint state for resume (from `X-Last-Checkpoint`). */
  readonly lastCheckpoint?: Record<string, unknown> | undefined;
  /** ISO timestamp of the last checkpoint (from `X-Checkpoint-At`). */
  readonly lastCheckpointAt?: string | undefined;
  /** Inbound distributed-tracing context (from W3C/Sentry trace headers). */
  readonly trace?: RunContext["trace"] | undefined;
};

const fireAndForget = (promise: Promise<unknown>) => {
  promise.catch(() => undefined);
};

/**
 * Detects whether a thrown error indicates the run has reached a terminal
 * state on the server (e.g. cancellation, expiry, timeout). The server
 * returns HTTP 410 Gone from every lifecycle endpoint once a run is no
 * longer dispatchable.
 */
const isRunTerminatedError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") {
    return false;
  }
  const { status } = err as { status?: unknown | undefined };
  return status === 410;
};

/**
 * Wraps the SDK client so any 410 Gone response from a lifecycle endpoint
 * aborts the supplied controller. The wrapped client otherwise behaves
 * identically — errors still propagate to callers.
 */
const wrapWithCancelDetection = (
  sdkClient: RunContextClient,
  controller: AbortController
): RunContextClient => {
  const handle = (err: unknown): never => {
    if (isRunTerminatedError(err) && !controller.signal.aborted) {
      // Abort with a generic reason — the raw SDK error can carry response
      // bodies via `err.body` that we do not want propagated to abort
      // listeners or span attributes. Callers still see the original error
      // through the `throw` below.
      controller.abort(new Error("run terminated"));
    }
    throw err;
  };
  return new Proxy(sdkClient, {
    get: (target, prop, receiver) => {
      const original = Reflect.get(target, prop, receiver);
      if (typeof original !== "function") {
        return original;
      }
      return (...args: unknown[]) => {
        try {
          const result = (original as (...a: unknown[]) => unknown).apply(
            target,
            args
          );
          if (result instanceof Promise) {
            return result.catch(handle);
          }
          return result;
        } catch (err) {
          return handle(err);
        }
      };
    },
  }) as RunContextClient;
};

/**
 * Constructs a fully-wired {@link RunContext} from a low-level SDK client.
 *
 * The returned context provides logger, checkpoint, progress, heartbeat,
 * and all other run-lifecycle methods backed by real API calls.
 *
 * @param sdkClient - Low-level client implementing {@link RunContextClient}.
 * @param runId - The run identifier this context is scoped to.
 * @param options - Optional attempt number and abort signal.
 * @returns A {@link RunContext} ready for use in job/workflow handlers.
 */
export const createRunContext = (
  rawClient: RunContextClient,
  runId: string,
  options?: CreateRunContextOptions
): RunContext => {
  const pathParams = { runID: runId } as const;
  const attempt = options?.attempt ?? 1;
  const cancelController = new AbortController();
  // If the caller supplied an external signal, forward its abort to ours so
  // user-initiated cancels still propagate; server-initiated cancels (via
  // 410 Gone on any lifecycle endpoint) also abort the controller below.
  const externalSignal = options?.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      cancelController.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener(
        "abort",
        () => cancelController.abort(externalSignal.reason),
        { once: true }
      );
    }
  }
  const { signal } = cancelController;
  const sdkClient = wrapWithCancelDetection(rawClient, cancelController);

  return {
    runId,
    attempt,
    signal,
    ...(options?.secrets ? { secrets: options.secrets } : {}),
    ...(options?.previousError === undefined
      ? {}
      : { previousError: options.previousError }),
    ...(options?.lastCheckpoint === undefined
      ? {}
      : { lastCheckpoint: options.lastCheckpoint }),
    ...(options?.lastCheckpointAt === undefined
      ? {}
      : { lastCheckpointAt: options.lastCheckpointAt }),
    ...(options?.trace ? { trace: options.trace } : {}),

    logger: {
      info: (message, data) => {
        fireAndForget(
          sdkClient.logRun({
            pathParams,
            body: { level: "info", message, data },
          })
        );
      },
      warn: (message, data) => {
        fireAndForget(
          sdkClient.logRun({
            pathParams,
            body: { level: "warn", message, data },
          })
        );
      },
      error: (message, data) => {
        fireAndForget(
          sdkClient.logRun({
            pathParams,
            body: { level: "error", message, data },
          })
        );
      },
    },

    checkpoint: async (state) => {
      await sdkClient.checkpointRun({
        pathParams,
        body: { state, source: "sdk" },
      });
    },

    reportProgress: async (percent, message?) => {
      await sdkClient.progressRun({ pathParams, body: { percent, message } });
    },

    heartbeat: async () => {
      await sdkClient.heartbeatRun({ pathParams });
    },

    reportUsage: async (usage) => {
      await sdkClient.usageRun({
        pathParams,
        body: {
          provider: usage.provider,
          model: usage.model,
          prompt_tokens: usage.promptTokens,
          completion_tokens: usage.completionTokens,
          total_tokens: usage.totalTokens,
          cost_microusd: usage.costMicrousd,
        },
      });
    },

    logToolCall: async (toolCall) => {
      await sdkClient.toolCallRun({
        pathParams,
        body: {
          tool_name: toolCall.toolName,
          input: toolCall.input,
          output: toolCall.output,
          duration_ms: toolCall.durationMs,
          status: toolCall.status,
        },
      });
    },

    saveOutput: async (key, value, schema?) => {
      await sdkClient.outputRun({ pathParams, body: { key, value, schema } });
    },

    waitForEvent: async (eventKey, eventOptions?) => {
      if (eventOptions?.notifyUrl !== undefined) {
        assertHttpsUrl(eventOptions.notifyUrl, "notifyUrl");
      }
      const result = await sdkClient.waitForEventRun({
        pathParams,
        body: {
          event_key: eventKey,
          timeout_secs: eventOptions?.timeoutSecs,
          notify_url: eventOptions?.notifyUrl,
        },
      });
      return result as {
        status: string;
        eventKey: string;
        triggerId: string;
        expiresAt: string;
      };
    },

    spawn: async (spawnOptions) => {
      const result = await sdkClient.spawnRun({
        pathParams,
        body: {
          job_slug: spawnOptions.jobSlug,
          project_id: spawnOptions.projectId,
          payload: spawnOptions.payload,
          priority: spawnOptions.priority,
        },
      });
      return result as { id: string };
    },

    continue: async (payload?) => {
      const result = await sdkClient.continueRun({
        pathParams,
        body: payload ? { payload } : undefined,
      });
      return result as { id: string };
    },

    annotate: async (annotations) => {
      await sdkClient.annotateRun({ pathParams, body: { annotations } });
    },

    complete: async (result?) => {
      await sdkClient.completeRun({
        pathParams,
        body: result ? { result } : undefined,
      });
    },

    fail: async (error) => {
      await sdkClient.failRun({ pathParams, body: { error } });
    },

    state: {
      get: async (key) => {
        const result = (await sdkClient.getStateByRunIdAndKey({
          pathParams: { runID: runId, key },
        })) as { value?: unknown | undefined } | null | undefined;
        return result?.value;
      },
      set: async (key, value) => {
        await sdkClient.stateRun({ pathParams, body: { key, value } });
      },
      delete: async (key) => {
        await sdkClient.deleteState({
          pathParams: { runID: runId, key },
        });
      },
      list: async () => {
        const result = (await sdkClient.getStateByRunId({ pathParams })) as
          | ReadonlyArray<{
              state_key?: string | undefined;
              key?: string | undefined;
              value: unknown;
              updated_at?: string | undefined;
              updatedAt?: string | undefined;
            }>
          | null
          | undefined;
        const rows = Array.isArray(result) ? result : [];
        return rows.map((row) => ({
          key: row.state_key ?? row.key ?? "",
          value: row.value,
          updatedAt: row.updated_at ?? row.updatedAt ?? "",
        }));
      },
    },

    memory: {
      get: async (key) => {
        const result = (await sdkClient.getMemoryByRunIdAndKey({
          pathParams: { runID: runId, key },
        })) as { value?: unknown | undefined } | null | undefined;
        return result?.value;
      },
      set: async (key, value, ttlSecs) => {
        await sdkClient.memoryRun({
          pathParams: { runID: runId, key },
          body: { value, ttl_secs: ttlSecs },
        });
      },
      delete: async (key) => {
        await sdkClient.deleteMemory({
          pathParams: { runID: runId, key },
        });
      },
      list: async () => {
        const result = (await sdkClient.getMemory({ pathParams })) as
          | ReadonlyArray<{
              memory_key?: string | undefined;
              key?: string | undefined;
              value: unknown;
              updated_at?: string | undefined;
              updatedAt?: string | undefined;
            }>
          | null
          | undefined;
        const rows = Array.isArray(result) ? result : [];
        return rows.map((row) => ({
          key: row.memory_key ?? row.key ?? "",
          value: row.value,
          updatedAt: row.updated_at ?? row.updatedAt ?? "",
        }));
      },
    },

    streamChunk: async (chunk, streamOptions?) => {
      await sdkClient.streamRun({
        pathParams,
        body: {
          chunk,
          stream_id: streamOptions?.streamId,
          done: streamOptions?.done,
        },
      });
    },
  };
};
