import type {
  ServerMessage,
  WorkerMessage,
  WorkerTransport,
} from "../src/worker/types";

/**
 * Test helper: a duplex worker transport backed by two in-memory queues.
 * The producer side ({@link FakeTransportHandle.push}) lets the test
 * inject server-pushed messages; the consumer side
 * ({@link FakeTransportHandle.sent}) captures every message the worker
 * sends back.
 */
export type FakeTransportHandle = {
  readonly transport: WorkerTransport;
  readonly sent: WorkerMessage[];
  readonly push: (message: ServerMessage) => void;
  readonly endStream: () => void;
};

export const createFakeTransport = (): FakeTransportHandle => {
  const sent: WorkerMessage[] = [];
  const queue: ServerMessage[] = [];
  const waiters: Array<(value: IteratorResult<ServerMessage>) => void> = [];
  let closed = false;

  const transport: WorkerTransport = {
    send: (message) => {
      sent.push(message);
      return Promise.resolve();
    },
    receive: () => ({
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (closed) {
            return Promise.resolve({ value: undefined, done: true } as const);
          }
          const ready = queue.shift();
          if (ready) {
            return Promise.resolve({ value: ready, done: false } as const);
          }
          return new Promise<IteratorResult<ServerMessage>>((resolve) => {
            waiters.push(resolve);
          });
        },
      }),
    }),
    close: () => {
      closed = true;
      while (waiters.length > 0) {
        const w = waiters.shift();
        w?.({ value: undefined, done: true } as const);
      }
      return Promise.resolve();
    },
  };

  return {
    transport,
    sent,
    push: (message) => {
      const w = waiters.shift();
      if (w) {
        w({ value: message, done: false });
      } else {
        queue.push(message);
      }
    },
    endStream: () => {
      closed = true;
      while (waiters.length > 0) {
        const w = waiters.shift();
        w?.({ value: undefined, done: true } as const);
      }
    },
  };
};
