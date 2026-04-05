/**
 * `@strait/worker` -- Worker/executor framework for the Strait SDK.
 *
 * Polls for pending runs, matches them to registered job definitions,
 * and executes them with full RunContext wiring and concurrency control.
 *
 * @module
 */
export {
  createWorker,
  type CreateWorkerOptions,
  type Worker,
  type WorkerJob,
} from "./worker";
