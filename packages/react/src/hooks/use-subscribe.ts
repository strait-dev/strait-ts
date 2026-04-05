import { useEffect, useRef, useState } from "react";

import type { RunStreamEvent } from "@strait/ts";

import { useStraitClient } from "../context";

/**
 * Options for {@link useSubscribe}.
 */
export type UseSubscribeOptions = {
  /** Filter events by type. */
  readonly eventTypes?: readonly string[];
  /** Filter events by log level. */
  readonly level?: string;
  /** Maximum number of events to retain in memory. */
  readonly maxEvents?: number;
};

const terminalStatuses = new Set([
  "completed",
  "failed",
  "timed_out",
  "crashed",
  "system_failed",
  "canceled",
  "expired",
  "dead_letter",
]);

/**
 * Subscribes to real-time events for a run using polling.
 *
 * Returns an array of received events that grows as new events arrive.
 * The subscription is automatically cleaned up when the component
 * unmounts or the run reaches a terminal status.
 *
 * @param runId - The run identifier to subscribe to.
 * @param options - Subscription configuration.
 * @returns The list of received events.
 *
 * @example
 * ```tsx
 * function RunLog({ runId }: { runId: string }) {
 *   const events = useSubscribe(runId, { eventTypes: ["log"] });
 *   return (
 *     <ul>
 *       {events.map((e) => (
 *         <li key={e.id}>{e.message}</li>
 *       ))}
 *     </ul>
 *   );
 * }
 * ```
 */
export const useSubscribe = (
  runId: string,
  options?: UseSubscribeOptions,
): readonly RunStreamEvent[] => {
  const client = useStraitClient();
  const [events, setEvents] = useState<RunStreamEvent[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const maxEvents = options?.maxEvents ?? 1000;

  // Serialize options into stable primitives for the dependency array
  const eventTypesKey = options?.eventTypes?.join(",") ?? "";
  const levelKey = options?.level ?? "";

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;

    const poll = async () => {
      let cursor: string | undefined;

      for (;;) {
        if (controller.signal.aborted) {
          break;
        }

        let receivedCount = 0;

        try {
          const response = (await client.operationsPromise
            .getV1RunsByRunIDEvents({
              pathParams: { runID: runId },
              query: {
                cursor,
                limit: "50",
                ...(eventTypesKey ? { type: eventTypesKey } : {}),
                ...(levelKey ? { level: levelKey } : {}),
              },
            })) as {
            data?: RunStreamEvent[];
            next_cursor?: string;
          };

          const newEvents = response.data ?? [];
          receivedCount = newEvents.length;

          if (newEvents.length > 0) {
            setEvents((prev) => {
              const updated = [...prev, ...newEvents];
              return updated.length > maxEvents
                ? updated.slice(-maxEvents)
                : updated;
            });
            cursor = response.next_cursor ?? newEvents.at(-1)?.id;
          }

          // Check terminal status
          const run = (await client.operationsPromise.getV1RunsByRunID({
            pathParams: { runID: runId },
          })) as { status?: string };

          if (run.status && terminalStatuses.has(run.status)) {
            break;
          }
        } catch {
          if (controller.signal.aborted) {
            break;
          }
          // Non-abort errors: wait longer before retrying
          receivedCount = 0;
        }

        await new Promise<void>((resolve) => {
          setTimeout(resolve, receivedCount > 0 ? 500 : 2000);
        });
      }
    };

    poll();

    return () => {
      controller.abort();
    };
  }, [runId, client, eventTypesKey, levelKey, maxEvents]);

  return events;
};
