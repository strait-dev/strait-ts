import { terminalRunStatuses } from "../status";

/**
 * A single event from a run's event stream.
 */
export type RunStreamEvent = {
  readonly id: string;
  readonly type: string;
  readonly created_at: string;
  readonly run_id: string;
  readonly message?: string | undefined;
  readonly data?: unknown | undefined;
  readonly [key: string]: unknown;
};

/**
 * Options for {@link subscribeToRun}.
 */
export type SubscribeToRunOptions = {
  /**
   * Initial polling delay in milliseconds.
   *
   * @default 500
   */
  readonly initialDelayMs?: number | undefined;
  /**
   * Maximum polling delay in milliseconds. The delay backs off
   * exponentially when no new events are received.
   *
   * @default 5000
   */
  readonly maxDelayMs?: number | undefined;
  /**
   * Backoff multiplier applied after an empty poll.
   *
   * @default 1.5
   */
  readonly factor?: number | undefined;
  /** Optional AbortSignal to cancel the subscription. */
  readonly signal?: AbortSignal | undefined;
  /** When provided, only events matching these types are yielded. */
  readonly eventTypes?: readonly string[] | undefined;
  /** When provided, only events at this log level are fetched. */
  readonly level?: string | undefined;
};

type EventListResponse = {
  readonly data?: readonly RunStreamEvent[] | undefined;
  readonly items?: readonly RunStreamEvent[] | undefined;
  readonly next_cursor?: string | undefined;
  readonly nextCursor?: string | undefined;
};

type EventListFetcher = (input: {
  readonly pathParams: { readonly runID: string };
  readonly query?: Readonly<Record<string, string | undefined>>;
}) => Promise<EventListResponse>;

type RunStatusFetcher = (input: {
  readonly pathParams: { readonly runID: string };
}) => Promise<{
  readonly status?: string | undefined;
  readonly [key: string]: unknown;
}>;

/**
 * Opens a live event stream (SSE) for a run. Yields {@link RunStreamEvent}
 * objects until the stream closes (terminal status, server connection cap,
 * or transient error). Used by {@link subscribeToRunStreaming}.
 */
export type RunStreamOpener = (params: {
  readonly runID: string;
  readonly signal?: AbortSignal | undefined;
  readonly eventTypes?: readonly string[] | undefined;
  readonly level?: string | undefined;
}) => AsyncIterable<RunStreamEvent>;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Subscribes to a run's event stream using cursor-tracked polling.
 *
 * Yields {@link RunStreamEvent} objects as they arrive. Uses exponential
 * backoff when no new events are available and resets the delay when
 * new data arrives. Automatically terminates when the run reaches a
 * terminal status (completed, failed, timed_out, etc.) after draining
 * any remaining events.
 *
 * @param listEvents - Function that fetches events for a run (typically `client.runs.listEventsByRunId`).
 * @param getRun - Function that fetches the current run status (typically `client.runs.get`).
 * @param runID - The run identifier to subscribe to.
 * @param options - Polling configuration.
 * @returns An async generator yielding run events in order.
 *
 * @example
 * ```ts
 * for await (const event of subscribeToRun(
 *   (input) => client.runs.listEventsByRunId(input),
 *   (input) => client.runs.get(input),
 *   "run_abc123",
 *   { signal: AbortSignal.timeout(60_000) },
 * )) {
 *   console.log(`[${event.type}] ${event.message}`);
 * }
 * ```
 */
export async function* subscribeToRun(
  listEvents: EventListFetcher,
  getRun: RunStatusFetcher,
  runID: string,
  options?: SubscribeToRunOptions
): AsyncGenerator<RunStreamEvent> {
  const initialDelay = options?.initialDelayMs ?? 500;
  const maxDelay = options?.maxDelayMs ?? 5000;
  const factor = options?.factor ?? 1.5;

  let cursor: string | undefined;
  let delay = initialDelay;

  const buildQuery = (): Readonly<Record<string, string | undefined>> => ({
    cursor,
    limit: "50",
    ...(options?.eventTypes?.length
      ? { type: options.eventTypes.join(",") }
      : {}),
    ...(options?.level ? { level: options.level } : {}),
  });

  while (true) {
    if (options?.signal?.aborted) {
      return;
    }

    // biome-ignore lint/performance/noAwaitInLoops: sequential by design
    const response = await listEvents({
      pathParams: { runID },
      query: buildQuery(),
    });

    const events = response.data ?? response.items ?? [];

    if (events.length > 0) {
      for (const event of events) {
        yield event;
      }
      cursor = response.next_cursor ?? response.nextCursor ?? events.at(-1)?.id;
      delay = initialDelay;
    } else {
      delay = Math.min(maxDelay, Math.round(delay * factor));
    }

    // Check if the run has reached a terminal status
    const run = await getRun({ pathParams: { runID } });
    if (run.status && terminalRunStatuses.has(run.status)) {
      // Final drain: fetch any events written between last poll and status check
      const finalResponse = await listEvents({
        pathParams: { runID },
        query: { ...buildQuery(), limit: "100" },
      });
      const finalEvents = finalResponse.data ?? finalResponse.items ?? [];
      for (const event of finalEvents) {
        yield event;
      }
      return;
    }

    await sleep(delay);
  }
}

/**
 * SSE-first run subscription with polling backfill.
 *
 * Prefers the server's live SSE stream for low-latency delivery, and uses
 * cursor-based polling to (a) backfill events written before the stream
 * attached and (b) cover the gap whenever the stream drops — the server caps
 * connections (~30 min) and does not support `Last-Event-ID` resume. Events
 * are de-duplicated by `id` across both paths. Terminates on terminal status
 * after a final drain.
 *
 * Stays API-compatible with {@link subscribeToRun}: yields the same
 * {@link RunStreamEvent} objects in order and honours the same options
 * (polling knobs apply to the backfill/reconnect cadence).
 *
 * @param openStream - Opens the live SSE stream (typically wired to the
 *   client's `config.baseUrl` + `getAuthHeaders()` via the SSE primitive).
 * @param listEvents - Fetches events for backfill (typically `client.runs.listEventsByRunId`).
 * @param getRun - Fetches current run status (typically `client.runs.get`).
 * @param runID - The run identifier to subscribe to.
 * @param options - Subscription configuration.
 */
/** Mutable cursor shared between the polling backfill and the live stream. */
type CursorState = { cursor: string | undefined };

/**
 * Upper bound on the de-dup set so a very long-lived run can't grow it without
 * limit. Drops the oldest id on overflow (insertion order). Re-delivery of an
 * id evicted long ago is astronomically unlikely given the cursor advances.
 */
const SEEN_CAP = 10_000;
const rememberSeen = (seen: Set<string>, id: string): void => {
  if (seen.size >= SEEN_CAP) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) {
      seen.delete(oldest);
    }
  }
  seen.add(id);
};

const buildEventQuery = (
  state: CursorState,
  options?: SubscribeToRunOptions
): Readonly<Record<string, string | undefined>> => ({
  cursor: state.cursor,
  limit: "100",
  ...(options?.eventTypes?.length
    ? { type: options.eventTypes.join(",") }
    : {}),
  ...(options?.level ? { level: options.level } : {}),
});

/** Drains every currently-available event (cursor-paged), emitting unseen ones. */
async function* drainCatchUp(
  listEvents: EventListFetcher,
  runID: string,
  options: SubscribeToRunOptions | undefined,
  state: CursorState,
  seen: Set<string>
): AsyncGenerator<RunStreamEvent> {
  while (true) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential by design
    const response = await listEvents({
      pathParams: { runID },
      query: buildEventQuery(state, options),
    });
    const events = response.data ?? response.items ?? [];
    for (const event of events) {
      if (!seen.has(event.id)) {
        rememberSeen(seen, event.id);
        yield event;
      }
    }
    const next =
      response.next_cursor ?? response.nextCursor ?? events.at(-1)?.id;
    if (events.length === 0 || !next || next === state.cursor) {
      if (next) {
        state.cursor = next;
      }
      return;
    }
    state.cursor = next;
  }
}

const isRunTerminal = async (
  getRun: RunStatusFetcher,
  runID: string
): Promise<boolean> => {
  const run = await getRun({ pathParams: { runID } });
  return Boolean(run.status && terminalRunStatuses.has(run.status));
};

/** Consumes one live SSE connection, emitting unseen events; swallows errors. */
async function* consumeLiveStream(
  openStream: RunStreamOpener,
  runID: string,
  options: SubscribeToRunOptions | undefined,
  state: CursorState,
  seen: Set<string>
): AsyncGenerator<RunStreamEvent> {
  try {
    for await (const event of openStream({
      runID,
      signal: options?.signal,
      eventTypes: options?.eventTypes,
      level: options?.level,
    })) {
      const id = typeof event.id === "string" ? event.id : "";
      if (id && seen.has(id)) {
        continue;
      }
      if (id) {
        rememberSeen(seen, id);
        state.cursor = id;
      }
      yield event;
    }
  } catch {
    // Stream error (network/cap) — caller reconnects via the backfill.
  }
}

export async function* subscribeToRunStreaming(
  openStream: RunStreamOpener,
  listEvents: EventListFetcher,
  getRun: RunStatusFetcher,
  runID: string,
  options?: SubscribeToRunOptions
): AsyncGenerator<RunStreamEvent> {
  const seen = new Set<string>();
  const state: CursorState = { cursor: undefined };
  const reconnectDelay = options?.initialDelayMs ?? 500;

  while (true) {
    if (options?.signal?.aborted) {
      return;
    }
    // Backfill the gap before/between streams, then stop if already terminal.
    yield* drainCatchUp(listEvents, runID, options, state, seen);
    // biome-ignore lint/performance/noAwaitInLoops: sequential by design
    if (await isRunTerminal(getRun, runID)) {
      yield* drainCatchUp(listEvents, runID, options, state, seen);
      return;
    }
    // Live stream until it closes (terminal, the server's connection cap, or
    // a transient drop). The next loop's backfill covers any gap.
    yield* consumeLiveStream(openStream, runID, options, state, seen);
    if (options?.signal?.aborted) {
      return;
    }
    if (await isRunTerminal(getRun, runID)) {
      yield* drainCatchUp(listEvents, runID, options, state, seen);
      return;
    }
    await sleep(reconnectDelay);
  }
}
