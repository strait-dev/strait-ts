/**
 * The reconnect option of a worker, alone: the test helpers have it too, and their types name no Effect type.
 *
 * @module
 */
import type { Duration } from "../duration";

/**
 * When a worker connects again: after a delay that doubles from `initialDelay` to `maxDelay`, with symmetric jitter.
 *
 * @example
 * ```ts
 * import { createWorker, type ReconnectConfig } from "@strait/ts/worker";
 *
 * const reconnect: ReconnectConfig = { initialDelay: "500ms", maxDelay: "1m", jitter: 0.25, maxAttempts: 20 };
 * const worker = createWorker({ jobs: [], reconnect });
 * ```
 */
export interface ReconnectConfig {
  /** The first delay. Default: `"250ms"`. */
  readonly initialDelay?: Duration | undefined;
  /** 0.25, the default, spreads each delay by up to 25% both ways. */
  readonly jitter?: number | undefined;
  /** Stop with `reconnects_exhausted` after this many failed streams in a row. Left out, it tries for ever. */
  readonly maxAttempts?: number | undefined;
  /** The longest delay. Default: `"30s"`. */
  readonly maxDelay?: Duration | undefined;
}
