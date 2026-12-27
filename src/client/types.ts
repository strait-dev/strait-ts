/**
 * The plain types of the client: its options, the messages of a run stream, a page of a list, and the options of a
 * wait. This module imports nothing from Effect, so the Promise entry can carry it.
 *
 * @module
 */
import type { Duration } from "../duration";
import type { RunId } from "./ids";

/**
 * How a client reaches the Strait API.
 *
 * @example
 * ```ts
 * import { clientLayer, type ClientOptions } from "@strait/ts/effect";
 *
 * const options: ClientOptions = {
 *   apiUrl: "https://strait.example.com",
 *   apiKey: "strait_...",
 *   timeout: "10s",
 *   // Retries after the first request: this client sends up to 3 requests.
 *   retry: { maxRetries: 2 },
 * };
 * const live = clientLayer(options);
 * ```
 */
export interface ClientOptions {
  /**
   * Allows plain `http://` for a host that is not local, such as `http://strait:8080` in a private network. The API key
   * then travels without encryption. Default: `STRAIT_ALLOW_HTTP`, else `false`.
   */
  readonly allowHttp?: boolean | undefined;
  /**
   * The API key, sent as a bearer token. It is never logged or put in an error. Default: `STRAIT_API_KEY`. In a browser
   * there is none: a client with an API key does not start there, because everybody can read what a page holds.
   */
  readonly apiKey?: string | undefined;
  /**
   * The URL of the Strait API: `https://`, or `http://` for localhost only unless `allowHttp` is set. Default: `STRAIT_API_URL`, then
   * `STRAIT_BASE_URL`; without any, `createClient` throws. In a browser, the URL of a route of your server that checks the
   * user and adds the API key.
   */
  readonly apiUrl?: string | undefined;
  /** Headers sent with every request, such as the session token your route checks when the client runs in a browser. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /**
   * Retries of a `429`, and for a read or a call with an idempotency key also of a `500`, `502`, `503` or `504`, a
   * timeout, a network failure, and the `409` of a key whose first request is still being processed.
   */
  readonly retry?:
    | {
        /**
         * How many times a call is sent again after its first request: `maxRetries: 2` sends up to 3 requests.
         * Default 3; 0 turns retries off.
         */
        readonly maxRetries?: number | undefined;
        /** The longest wait before a retry. A longer `Retry-After` is not waited for. Default `"30s"`. */
        readonly maxDelay?: Duration | undefined;
      }
    | undefined;
  /** How long one attempt of a call may take, its body included, 1 ms or more. Default `"30s"`. */
  readonly timeout?: Duration | undefined;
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
  readonly eventId?: string | undefined;
  /** The result of the run, when it completed. */
  readonly result?: unknown;
  /** The run the message is about. */
  readonly runId?: RunId | undefined;
  /** The order of the message among those of the run. */
  readonly seq?: number | undefined;
  /** The status of the run now. */
  readonly status?: string | undefined;
  /** When the change happened. */
  readonly timestamp?: string | undefined;
  /** The kind of message, such as `status_change`. */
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
 * const options: WaitOptions = { pollInterval: "500ms", timeout: "1m" };
 * ```
 */
export interface WaitOptions {
  /** The time between two reads of the run. Default `"1s"`. */
  readonly pollInterval?: Duration | undefined;
  /** How long to wait in all, with a last read of the run at the end. Then the call fails with `strait.timeout`; the run goes on. Default `"5m"`. */
  readonly timeout?: Duration | undefined;
}
