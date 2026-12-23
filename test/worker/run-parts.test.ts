/**
 * The rules of `worker.run()` with a process of the test: what each signal, stop and error does. The same rules with
 * real processes and real signals are in `run.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { LogEntry } from "../../src/log/logger";
import { configError } from "../../src/worker/errors";
import { runWorker } from "../../src/worker/run";

const SIGNALS = ["SIGTERM", "SIGINT"] as const;
const before = SIGNALS.map((signal) => process.listeners(signal));
const spies = () => ({
  exit: spyOn(process, "exit").mockImplementation((() => undefined) as never),
  timer: spyOn(globalThis, "setTimeout").mockImplementation((() => ({
    unref: () => undefined,
  })) as never),
});
let on: ReturnType<typeof spies>;

beforeEach(() => {
  on = spies();
  process.exitCode = 0;
});
afterEach(() => {
  for (const spy of Object.values(on)) {
    spy.mockRestore();
  }
  SIGNALS.forEach((signal, index) => {
    for (const listener of process.listeners(signal)) {
      if (!before[index]?.includes(listener)) {
        process.off(signal, listener);
      }
    }
  });
  process.exitCode = 0;
});

/** A worker that ends when the test says so. */
const started = (saysWhy = true) => {
  const { promise: closed, reject, resolve } = Promise.withResolvers<void>();
  const lines: LogEntry[] = [];
  let drains = 0;
  const ran = runWorker({
    closed,
    drain: () => {
      drains += 1;
      return Promise.reject(new Error("the error of closed"));
    },
    log: (line) => lines.push(line),
    saysWhy: () => saysWhy,
    start: () => Promise.reject(new Error("the error of closed")),
  });
  return { ran, reject, resolve, lines, drains: () => drains };
};

/** Runs the one timer of this many milliseconds. */
const pass = (ms: number) => {
  const timers = on.timer.mock.calls.filter(([, after]) => after === ms);
  expect(timers).toHaveLength(1);
  const [run] = timers[0] ?? [];
  expect(run).toBeFunction();
  (run as () => void)();
};

/** Runs the timer that ends a process which something keeps alive. */
const passGrace = () => pass(5000);

describe("worker.run()", () => {
  test("a signal drains once, and one that npm sent on within 500 ms is the same one, also when it is heard late", async () => {
    const worker = started();
    process.emit("SIGTERM");
    process.emit("SIGTERM");
    // The time has passed, and the process has not yet heard what came while it was busy.
    pass(500);
    process.emit("SIGTERM");
    expect(worker.drains()).toBe(1);
    expect(on.exit).not.toHaveBeenCalled();
    worker.resolve();
    await worker.ran;
    expect(process.exitCode).toBe(0);
    passGrace();
    expect(on.exit).toHaveBeenCalledWith(0);
    expect(worker.lines.map(({ level }) => level)).toEqual(["info", "warn"]);
  });

  test.each([
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const)(
    "a second signal, %s, ends the process at once with %i",
    (signal, code) => {
      started();
      process.emit("SIGTERM");
      pass(500);
      pass(1);
      process.emit(signal);
      expect(on.exit).toHaveBeenCalledWith(code);
    }
  );

  test.each([
    ["is logged when the worker did not log it", false, 1],
    ["is not logged twice", true, 0],
  ] as const)(
    "an error makes the exit code 1 and %s",
    async (_, saysWhy, lines) => {
      const worker = started(saysWhy);
      worker.reject(configError("It has no key", "Set one"));
      await worker.ran;
      expect(process.exitCode).toBe(1);
      expect(worker.lines).toHaveLength(lines);
      passGrace();
      expect(on.exit).toHaveBeenCalledWith(1);
    }
  );

  test("a worker that the customer stopped leaves the process and its signals alone", async () => {
    const worker = started();
    worker.resolve();
    await worker.ran;
    expect(on.timer).not.toHaveBeenCalled();
    expect(SIGNALS.map((signal) => process.listeners(signal))).toEqual(before);
  });
});
