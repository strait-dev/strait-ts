/**
 * The plain types of the client: its options, the messages of a run stream, a page of a list, and the options of a
 * wait. This module imports nothing from Effect, so the Promise entry can carry it.
 *
 * @module
 */
import type { RunId } from "./ids";

/**
 * How a client reaches the Strait API.
 *
 * @example
 * ```ts
 * import { createClient, type ClientOptions } from "@strait/ts";
 *
 * const options: ClientOptions = {
 *   baseUrl: "https://api.strait.dev",
 *   apiKey: "strait_...",
 *   timeoutMs: 10_000,
 *   // Retries after the first request: attempts: 2 sends up to 3 requests.
 *   retry: { attempts: 2 },
 * };
 * const client = createClient(options);
 * ```
 */
export interface ClientOptions {
  /**
   * The API key, sent as a bearer token. It is never logged or put in an error. Default: `STRAIT_API_KEY`. In a browser
   * there is none: a client with an API key does not start there, because everybody can read what a page holds.
   */
  readonly apiKey?: string | undefined;
  /**
   * The URL of the Strait API: `https://`, or `http://` for localhost only. Default: `STRAIT_API_URL`, then
   * `STRAIT_BASE_URL`, then `https://api.strait.dev`. In a browser, the URL of a route of your server that checks the
   * user and adds the API key.
   */
  readonly baseUrl?: string | undefined;
  /** Headers sent with every request, such as the session token your route checks when the client runs in a browser. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Retries of `429`, `503` and network failures. */
  readonly retry?:
    | {
        /**
         * How many times a call is retried after its first request: `attempts: 2` sends up to 3 requests.
         * Default 3; 0 turns retries off.
         */
        readonly attempts?: number | undefined;
        /** The longest wait before a retry, in milliseconds. A longer `Retry-After` is not waited for. Default 30000. */
        readonly maxDelayMs?: number | undefined;
      }
    | undefined;
  /** How long one attempt of a call may take, its body included, in milliseconds. Default 30000. */
  readonly timeoutMs?: number | undefined;
}

/**
 * One message of the stream of a run: a change of its status, with the run's attempt, error and result when it ended.
 *
 * @example
 * ```ts
 * import type { RunStreamMessage } from "@strait/ts";
 *
 * const ended = (message: RunStreamMessage) => message.status === "completed";
 * ```
 */
export interface RunStreamMessage {
  /** The attempt of the run. */
  readonly attempt?: number | undefined;
  /** The error of the run, when it failed. */
  readonly error?: string | undefined;
  /** The public id of the event (`evt_...`). */
  readonly event_id?: string | undefined;
  /** The result of the run, when it completed. */
  readonly result?: unknown;
  /** The run the message is about. */
  readonly run_id?: RunId | undefined;
  /** The order of the message among those of the run. */
  readonly seq?: number | undefined;
  /** The status of the run now. */
  readonly status?: string | undefined;
  /** When the change happened. */
  readonly timestamp?: string | undefined;
  /** The kind of message, such as `run.completed`. */
  readonly type: string;
}

/**
 * The page envelope of every list operation of v2.
 *
 * @example
 * ```ts
 * import type { Page } from "@strait/ts";
 *
 * const empty: Page<string> = { data: [], has_more: false };
 * ```
 */
export interface Page<T> {
  readonly data?: readonly T[] | null | undefined;
  readonly has_more?: boolean | undefined;
  readonly next_cursor?: string | undefined;
}

/**
 * The input of a list operation: its query takes a `cursor`.
 *
 * @example
 * ```ts
 * import type { PagedInput } from "@strait/ts";
 *
 * const next: PagedInput = { query: { cursor: "c_2" } };
 * ```
 */
export interface PagedInput {
  readonly query?: { readonly cursor?: string | undefined } | undefined;
}

/**
 * How {@link waitForRunEffect} polls.
 *
 * @example
 * ```ts
 * import type { WaitOptions } from "@strait/ts";
 *
 * const options: WaitOptions = { intervalMs: 500, timeoutMs: 60_000 };
 * ```
 */
export interface WaitOptions {
  /** The time between two reads, in milliseconds. Default 1000. */
  readonly intervalMs?: number | undefined;
  /** How long to wait in all, in milliseconds. Default 300000. */
  readonly timeoutMs?: number | undefined;
}
