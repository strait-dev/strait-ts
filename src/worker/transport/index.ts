/**
 * `@strait/ts/worker/transport` — adapters that bridge the SDK's
 * transport-agnostic {@link WorkerTransport} to a concrete RPC stack.
 *
 * The Connect/gRPC adapter ({@link createConnectWorkerTransport}) is the
 * default for production. Tests can substitute their own
 * {@link WorkerTransport} via the same `transportFactory` option on
 * {@link createWorker}.
 */

export {
  fromWireServerMessage,
  fromWireWorkerMessage,
  toWireWorkerMessage,
} from "./codec";
export {
  type ConnectWorkerTransportOptions,
  createConnectWorkerTransport,
} from "./connect";
export { type AsyncPushQueue, createAsyncPushQueue } from "./queue";
