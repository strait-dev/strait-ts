/**
 * The Connect adapter of {@link GatewayLink}: `WorkerService.StreamTasks` over gRPC, wrapped once as
 * an Effect `Stream`. The `ErrorDetail` that the gateway attaches to a closing status becomes the
 * fields of {@link GatewayClosed}.
 *
 * @module
 */
import { create } from "@bufbuild/protobuf";
import type { Transport } from "@connectrpc/connect";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import type { Cause } from "effect";
import { Effect, Layer, Queue, Redacted, Result, Stream } from "effect";
import { ALLOW_HTTP_HINT, isLocal, isSafeAddress } from "../plain-http";
import type { WorkerMessage } from "./_generated/worker/v1/worker_pb";
import {
  ErrorDetailSchema,
  WorkerMessageSchema,
  WorkerService,
} from "./_generated/worker/v1/worker_pb";
import type { WorkerError } from "./errors";
import { configError } from "./errors";
import type { GatewayStream } from "./link";
import { GatewayClosed, GatewayLink } from "./link";
import { networkReason } from "./reasons";

const HAS_SCHEME = /^[a-z]+:\/\//iu;
const HAS_HTTPS = /^https:\/\//iu;
const CAMEL_BOUNDARY = /(?<lower>[a-z])(?<upper>[A-Z])/gu;

/**
 * Reads a worker address such as `strait.example.com:50051`, `https://strait.example.com` or, for a local
 * server, `localhost:50051`. A plain `http://` address is accepted only for a local host, because the
 * stream carries the API key; with `allowHttp` it is accepted for any host. A bare host that is not local always gets
 * `https://`.
 */
export const parseWorkerAddress = (
  address: string,
  allowHttp = false
): Result.Result<string, WorkerError> => {
  const trimmed = address.trim();
  const withScheme = HAS_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return Result.fail(
      configError(
        "The worker address is not a host or a URL",
        "Set STRAIT_WORKER_ADDR, or the address option, to a host such as strait.example.com:50051"
      )
    );
  }
  if (url.protocol === "https:") {
    // A bare local address is a dev server, which speaks plain HTTP/2.
    const plain = isLocal(url) && !HAS_HTTPS.test(trimmed);
    return Result.succeed(plain ? `http://${url.host}` : `https://${url.host}`);
  }
  if (isSafeAddress(url, allowHttp)) {
    return Result.succeed(`http://${url.host}`);
  }
  return Result.fail(
    configError(
      `The worker address uses ${url.protocol} for a host that is not local`,
      `Use an https:// address in STRAIT_WORKER_ADDR, or the address option. ${ALLOW_HTTP_HINT}`
    )
  );
};

const statusName = (code: Code): string =>
  (Code[code] ?? "unknown")
    .replace(CAMEL_BOUNDARY, "$<lower>_$<upper>")
    .toLowerCase();

/** Turns what a Connect stream threw into {@link GatewayClosed}. */
export const toGatewayClosed = (error: unknown): GatewayClosed => {
  const connect = ConnectError.from(error);
  const [detail] = connect.findDetails(ErrorDetailSchema);
  const reason = detail === undefined ? networkReason(error) : undefined;
  return GatewayClosed.make({
    status: statusName(connect.code),
    message: detail?.message || connect.rawMessage,
    code: detail?.code ?? 0,
    field: detail?.field ?? "",
    retryAfterMs: Number(detail?.retryAfterMs ?? 0n),
    minimumVersion: detail?.minimumVersion ?? "",
    maximumVersion: detail?.maximumVersion ?? "",
    ...(reason === undefined ? {} : { reason }),
  });
};

/**
 * How a dead connection is noticed, such as one that a network dropped without a word: a ping after 20 s without data,
 * and 10 s to answer it. The gateway takes a ping every 10 s at most.
 */
const PING = { pingIntervalMs: 20_000, pingTimeoutMs: 10_000 };

/** Options of {@link makeConnectLink}. */
export interface ConnectLinkOptions {
  /** The API key, sent as `authorization: Bearer <key>`. */
  readonly apiKey: Redacted.Redacted<string>;
  /** The Connect transport, such as `createGrpcTransport` of `@connectrpc/connect-node`. */
  readonly transport: Transport;
}

/**
 * A {@link GatewayLink} over a Connect transport.
 *
 * @example
 * ```ts
 * import { createGrpcTransport } from "@connectrpc/connect-node"
 * import { Redacted } from "effect"
 * import { makeConnectLink } from "@strait/ts/effect"
 *
 * const link = makeConnectLink({
 *   transport: createGrpcTransport({ baseUrl: "https://strait.example.com" }),
 *   apiKey: Redacted.make("sk_live_..."),
 * })
 * ```
 */
export const makeConnectLink = (
  options: ConnectLinkOptions
): GatewayLink["Service"] => {
  const client = createClient(WorkerService, options.transport);
  const headers = {
    authorization: `Bearer ${Redacted.value(options.apiKey)}`,
  };
  return GatewayLink.of({
    open: Effect.gen(function* () {
      const outbound = yield* Queue.unbounded<WorkerMessage, Cause.Done>();
      const signal = yield* Effect.abortSignal;
      yield* Effect.addFinalizer(() => Queue.shutdown(outbound));
      const responses = client.streamTasks(
        Stream.toAsyncIterable(Stream.fromQueue(outbound)),
        { signal, headers }
      );
      const stream: GatewayStream = {
        send: (message) => Queue.offer(outbound, message).pipe(Effect.asVoid),
        messages: Stream.fromAsyncIterable(responses, toGatewayClosed),
        close: Queue.end(outbound).pipe(Effect.asVoid),
      };
      return stream;
    }),
  });
};

/**
 * The {@link GatewayLink} layer for a worker address and an API key, over gRPC with HTTP/2.
 *
 * @example
 * ```ts
 * import { Redacted } from "effect"
 * import { connectGatewayLink } from "@strait/ts/effect"
 *
 * const layer = connectGatewayLink({ address: "strait.example.com:50051", apiKey: Redacted.make("sk_live_...") })
 * ```
 */
export const connectGatewayLink = (options: {
  readonly address: string;
  /** Allows an `http://` address for a host that is not local. The API key then travels without encryption. */
  readonly allowHttp?: boolean | undefined;
  readonly apiKey: Redacted.Redacted<string>;
}): Layer.Layer<GatewayLink, WorkerError> =>
  Layer.effect(
    GatewayLink,
    Effect.map(
      Effect.fromResult(parseWorkerAddress(options.address, options.allowHttp)),
      (baseUrl) =>
        makeConnectLink({
          transport: createGrpcTransport({ baseUrl, ...PING }),
          apiKey: options.apiKey,
        })
    )
  );

/** A worker message from its fields, for tests and adapters. */
export const workerMessage = (
  payload: WorkerMessage["payload"]
): WorkerMessage => create(WorkerMessageSchema, { payload });
