import { terminalRunStatuses } from "../status";

/**
 * A single event from a run's event stream.
 */
export type RunStreamEvent = {
  readonly id: string;
  readonly type: string;
  readonly created_at: string;
  readonly run_id: string;
  readonly message?: string;
  readonly data?: unknown;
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
  readonly initialDelayMs?: number;
  /**
   * Maximum polling delay in milliseconds. The delay backs off
   * exponentially when no new events are received.
   *
   * @default 5000
   */
  readonly maxDelayMs?: number;
  /**
   * Backoff multiplier applied after an empty poll.
   *
   * @default 1.5
   */
  readonly factor?: number;
  /** Optional AbortSignal to cancel the subscription. */
  readonly signal?: AbortSignal;
  /** When provided, only events matching these types are yielded. */
  readonly eventTypes?: readonly string[];
  /** When provided, only events at this log level are fetched. */
  readonly level?: string;
};

type EventListResponse = {
  readonly data?: readonly RunStreamEvent[];
  readonly items?: readonly RunStreamEvent[];
  readonly next_cursor?: string;
  readonly nextCursor?: string;
};

type EventListFetcher = (input: {
  readonly pathParams: { readonly runID: string };
  readonly query?: Readonly<
    Record<string, string | undefined>
  >;
}) => Promise<EventListResponse>;

type RunStatusFetcher = (input: {
  readonly pathParams: { readonly runID: string };
}) => Promise<{ readonly status?: string; readonly [key: string]: unknown }>;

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
  options?: SubscribeToRunOptions,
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

  for (;;) {
    if (options?.signal?.aborted) {
      return;
    }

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
