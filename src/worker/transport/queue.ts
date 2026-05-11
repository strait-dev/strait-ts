/**
 * Single-producer / single-consumer async queue used by the Connect
 * transport to bridge the SDK's push-based `WorkerTransport.send` to the
 * Connect bidi-stream's pull-based `AsyncIterable` input.
 *
 * Closed and pending state are surfaced explicitly so a producer that
 * sends after `close()` raises rather than silently buffering forever.
 */
export type AsyncPushQueue<T> = {
  readonly push: (value: T) => void;
  readonly close: () => void;
  readonly drain: () => AsyncIterable<T>;
};

export const createAsyncPushQueue = <T>(): AsyncPushQueue<T> => {
  const buffer: T[] = [];
  let pendingResolve: ((value: IteratorResult<T>) => void) | null = null;
  let closed = false;

  const push = (value: T): void => {
    if (closed) {
      throw new Error("push after close");
    }
    if (pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve({ value, done: false });
      return;
    }
    buffer.push(value);
  };

  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    if (pendingResolve) {
      const resolve = pendingResolve;
      pendingResolve = null;
      resolve({ value: undefined as never, done: true });
    }
  };

  const drain = (): AsyncIterable<T> => ({
    [Symbol.asyncIterator]: (): AsyncIterator<T> => ({
      next: (): Promise<IteratorResult<T>> => {
        if (buffer.length > 0) {
          const value = buffer.shift() as T;
          return Promise.resolve({ value, done: false });
        }
        if (closed) {
          return Promise.resolve({ value: undefined as never, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          pendingResolve = resolve;
        });
      },
    }),
  });

  return { push, close, drain };
};
