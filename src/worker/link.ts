// biome-ignore-all lint/style/noExcessiveClassesPerFile: the GatewayLink service and the error its stream ends with belong together
/**
 * `GatewayLink`, the port between the worker and a gateway: it opens one stream, sends worker
 * messages and gives the gateway's messages as a `Stream`. The Connect adapter (`connect.ts`) speaks
 * gRPC; tests use a scripted fake gateway that replays the server's golden files.
 *
 * @module
 */
import type { Effect, Scope, Stream } from "effect";
import { Context, Schema } from "effect";

import type {
  ServerMessage,
  WorkerMessage,
} from "./_generated/worker/v1/worker_pb";

/**
 * How a stream ended other than with `OK`: the gRPC status and, when the gateway attached one, its
 * `ErrorDetail`. `code` is the protocol's `ErrorCode` number, 0 when there is no detail.
 */
export class GatewayClosed extends Schema.TaggedError<
  GatewayClosed,
  { readonly brand: unique symbol }
>()("GatewayClosed", {
  /** The gRPC status, in lower case, such as `unauthenticated` or `unavailable`. */
  status: Schema.String,
  message: Schema.String,
  /** The `ErrorCode` of the attached `ErrorDetail`, or 0. */
  code: Schema.Finite,
  field: Schema.String,
  retryAfterMs: Schema.Finite,
  minimumVersion: Schema.String,
  maximumVersion: Schema.String,
  /** Why the connection failed, in plain words, when the network or TLS failed. */
  reason: Schema.optional(Schema.String),
}) {}

/** One open stream to a gateway. */
export interface GatewayStream {
  /** Ends the worker's side of the stream; the gateway then ends it with `OK`. */
  readonly close: Effect.Effect<void>;
  /** The gateway's messages. It ends when the gateway ends the stream with `OK`. */
  readonly messages: Stream.Stream<ServerMessage, GatewayClosed>;
  /** Sends a message. After `close`, or once the stream ended, it does nothing. */
  readonly send: (message: WorkerMessage) => Effect.Effect<void>;
}

/**
 * The port to the gateway. `open` gives a new stream each time; closing its scope tears it down.
 *
 * @example
 * ```ts
 * import { Effect } from "effect"
 * import { GatewayLink } from "@strait/ts/effect"
 *
 * const firstMessage = Effect.scoped(
 *   Effect.gen(function* () {
 *     const link = yield* GatewayLink
 *     const stream = yield* link.open
 *     return stream
 *   }),
 * )
 * ```
 */
export class GatewayLink extends Context.Service<
  GatewayLink,
  {
    readonly open: Effect.Effect<GatewayStream, GatewayClosed, Scope.Scope>;
  }
>()("@strait/ts/worker/link/GatewayLink") {}
