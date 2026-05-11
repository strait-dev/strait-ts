/**
 * Hand-written operation surfaces that complement the generated REST
 * contracts. Currently exposes the orchestration-only WorkersService
 * (STR-509). Future hand-written services live alongside it.
 *
 * @module
 */
export {
  type ListWorkerTasksInput,
  type ListWorkersInput,
  type Worker,
  type WorkerDisconnectResponse,
  WorkerDisconnectResponseSchema,
  type WorkerIdInput,
  WorkerSchema,
  type WorkerTask,
  WorkerTaskSchema,
  type WorkerTasksListResponse,
  WorkerTasksListResponseSchema,
  type WorkersListResponse,
  WorkersListResponseSchema,
  WorkersServiceEffect,
  type WorkersServicePromise,
} from "./workers";
