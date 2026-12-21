/**
 * `@strait/ts/worker`: a long-running worker that holds a gRPC stream to Strait and runs the calls
 * of its jobs, on worker protocol 1.0.
 *
 * @module
 */

export {
  DeclaredErrorTypeId,
  type WorkerJob,
  type WorkerRunContext,
} from "./call";
export {
  createWorker,
  type WorkerHandle,
  type WorkerOptions,
} from "./create";
export { WorkerError } from "./errors";
export { PROTOCOL_VERSION } from "./protocol";
export type { ReconnectConfig, WorkerNotice } from "./worker";
