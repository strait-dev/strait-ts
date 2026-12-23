/**
 * `worker.run()`: a worker that is the process. It starts the worker, drains it on SIGTERM and SIGINT, and leaves the
 * process its exit code. This is a host edge: it reads the signals of the process and ends it.
 *
 * @module
 */
import type { Log } from "../log/logger";
import type { WorkerHandle } from "./create";
import type { WorkerError } from "./errors";

type Signal = "SIGINT" | "SIGTERM";

/** The exit code of a process that a signal ended at once, as a shell reports it: 128 and the number of the signal. */
const AT_ONCE: Readonly<Record<Signal, number>> = { SIGINT: 130, SIGTERM: 143 };

/**
 * `npm run` and `bun run` send a signal on to a process that already got it from the terminal. Within this time a
 * signal is the same one.
 */
const SAME_SIGNAL_MS = 500;

/** How long the process may go on after the worker stopped, for the code after `run()`. */
const GRACE_MS = 5000;

export interface RunParts {
  readonly closed: WorkerHandle["closed"];
  readonly drain: WorkerHandle["drain"];
  readonly log: Log;
  /** Whether the worker told why it stopped: it does once its settings were read. */
  readonly saysWhy: () => boolean;
  readonly start: WorkerHandle["start"];
}

/**
 * Calls `then` once a signal that comes is a new one. A busy process hears a signal late, so the time between two of them
 * says nothing: the second timer lets the process first hear each signal that came while it was busy.
 */
const afterSameSignal = (then: () => void): void => {
  setTimeout(() => setTimeout(then, 1).unref(), SAME_SIGNAL_MS).unref();
};

const exitCodeNow = (): number => Number(process.exitCode ?? 0);

/**
 * Ends the process after {@link GRACE_MS} if something keeps it alive: code that ignores its signal, or an open
 * connection. The timer itself keeps nothing alive, so a process that is done ends before.
 */
const endAfterGrace = (log: Log): void => {
  setTimeout(() => {
    log({
      level: "warn",
      event: "notice",
      message: `The worker stopped ${GRACE_MS / 1000} s ago and something keeps the process alive, such as a call that ignores ctx.signal or an open connection: the process ends now`,
    });
    process.exit(exitCodeNow());
  }, GRACE_MS).unref();
};

/** Runs the worker until it stops. It never rejects: an error is in the log, in the exit code and in `closed`. */
export const runWorker = async (worker: RunParts): Promise<void> => {
  let heard = false;
  let nextIsNew = false;
  const listeners = (["SIGTERM", "SIGINT"] as const).map((signal) => ({
    signal,
    hear: () => {
      if (!heard) {
        heard = true;
        afterSameSignal(() => {
          nextIsNew = true;
        });
        worker.log({
          level: "info",
          event: "notice",
          message: `${signal}: the worker takes no new calls and lets the running ones end. A second signal stops it at once`,
        });
        // Its error is the one of `closed`.
        worker.drain().catch(() => undefined);
      } else if (nextIsNew) {
        process.exit(AT_ONCE[signal]);
      }
    },
  }));
  for (const { signal, hear } of listeners) {
    process.on(signal, hear);
  }
  worker.start().catch(() => undefined);
  try {
    await worker.closed;
    if (!heard) {
      // The code of the customer stopped the worker: the process stays theirs.
      for (const { signal, hear } of listeners) {
        process.off(signal, hear);
      }
      return;
    }
  } catch (error) {
    if (!worker.saysWhy()) {
      const { code, message } = error as WorkerError;
      worker.log({
        level: "error",
        event: "stopped",
        message: `The worker did not start. ${message}`,
        code,
      });
    }
    process.exitCode = 1;
  }
  endAfterGrace(worker.log);
};
