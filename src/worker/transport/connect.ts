import type { Interceptor, Transport } from "@connectrpc/connect";
import { createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import { loadOtel } from "../../internal/otel";
import { assertHttpsUrl } from "../../internal/url/validate";
import { WorkerService } from "../_generated/worker/v1/worker_pb";
import type { ServerMessage, WorkerMessage, WorkerTransport } from "../types";
import { fromWireServerMessage, toWireWorkerMessage } from "./codec";
import { createAsyncPushQueue } from "./queue";

/** Configuration accepted by {@link createConnectWorkerTransport}. */
export type ConnectWorkerTransportOptions = {
  /** Base URL of the Strait API (e.g. `https://api.strait.dev`). */
  readonly baseUrl: string;
  /** API key forwarded as an `authorization: Bearer <key>` header. */
  readonly apiKey: string;
  /**
   * Pre-built Connect transport. Useful in tests to plug in a fake
   * server. When omitted, `createGrpcTransport` is used with HTTP/2.
   */
  readonly transport?: Transport | undefined;
  /** Extra Connect interceptors appended after the auth interceptor. */
  readonly interceptors?: readonly Interceptor[] | undefined;
  /**
   * Inject W3C trace context into the outbound stream when
   * `@opentelemetry/api` is installed and a span is active, so server spans
   * link to the worker's trace. Defaults to on; pass `false` to skip. Fires
   * at stream open (registration) — the per-connection trace.
   */
  readonly tracePropagation?: boolean | undefined;
};

const authInterceptor =
  (apiKey: string): Interceptor =>
  (next) =>
  (req) => {
    req.header.set("authorization", `Bearer ${apiKey}`);
    return next(req);
  };

/**
 * Connect interceptor that injects W3C trace context into outbound request
 * headers when `@opentelemetry/api` is installed and a span is active.
 * Exported for testing; not part of the `@strait/ts/worker/transport` surface.
 */
export const traceInterceptor: Interceptor = (next) => async (req) => {
  const otel = await loadOtel();
  if (otel) {
    otel.propagation.inject(otel.context.active(), req.header, {
      set: (carrier, key, value) => {
        (carrier as Headers).set(key, value);
      },
    });
  }
  return next(req);
};

const buildTransport = (options: ConnectWorkerTransportOptions): Transport => {
  if (options.transport) {
    return options.transport;
  }
  assertHttpsUrl(options.baseUrl, "baseUrl");
  return createGrpcTransport({
    baseUrl: options.baseUrl,
    interceptors: [
      authInterceptor(options.apiKey),
      ...(options.tracePropagation === false ? [] : [traceInterceptor]),
      ...(options.interceptors ?? []),
    ],
  });
};

/**
 * Opens a long-lived gRPC bidi-stream against
 * `strait.worker.v1.WorkerService.StreamTasks` and adapts it to the
 * SDK's {@link WorkerTransport} interface.
 *
 * The returned transport buffers `send()` calls in an in-memory queue
 * and exposes them to the Connect runtime as an `AsyncIterable`. Server
 * pushes flow back through `receive()`. `close()` shuts down both
 * directions; calling it twice is a no-op.
 *
 * @example
 * ```ts
 * const worker = createWorker({
 *   transportFactory: () => createConnectWorkerTransport({
 *     baseUrl: "https://api.strait.dev",
 *     apiKey: process.env.STRAIT_API_KEY!,
 *   }),
 *   ...
 * });
 * ```
 */
export const createConnectWorkerTransport = (
  options: ConnectWorkerTransportOptions
): WorkerTransport => {
  const transport = buildTransport(options);
  const client = createClient(WorkerService, transport);

  const outbound = createAsyncPushQueue<WorkerMessage>();
  let closed = false;

  const wireOutbound = (async function* () {
    for await (const m of outbound.drain()) {
      yield toWireWorkerMessage(m);
    }
  })();

  const stream = client.streamTasks(wireOutbound);

  const receive = async function* (): AsyncIterable<ServerMessage> {
    for await (const wire of stream) {
      const sdk = fromWireServerMessage(wire);
      if (sdk) {
        yield sdk;
      }
    }
  };

  return {
    send: (message: WorkerMessage): Promise<void> => {
      outbound.push(message);
      return Promise.resolve();
    },
    receive,
    close: (): Promise<void> => {
      if (closed) {
        return Promise.resolve();
      }
      closed = true;
      outbound.close();
      return Promise.resolve();
    },
  };
};
