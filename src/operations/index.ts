/**
 * Hand-written operation surfaces that complement the generated REST
 * contracts. Currently exposes the orchestration-only WorkersService
 * (STR-509). Future hand-written services live alongside it.
 *
 * @module
 */
export {
  type ListWorkersInput,
  type ListWorkerTasksInput,
  type Worker,
  type WorkerDisconnectResponse,
  WorkerDisconnectResponseSchema,
  type WorkerIdInput,
  WorkerSchema,
  type WorkersListResponse,
  WorkersListResponseSchema,
  WorkersServiceEffect,
  type WorkersServicePromise,
  type WorkerTask,
  WorkerTaskSchema,
  type WorkerTasksListResponse,
  WorkerTasksListResponseSchema,
} from "./workers";
