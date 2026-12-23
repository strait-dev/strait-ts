/**
 * `checkDeploy` as a step of CI: it prints the answer and sets the exit code of the process. The code of the workflows
 * runs in this process, so the exit code is 1 from the start and a thread of its own ends a process that hangs.
 *
 * @module
 */
import { Worker } from "node:worker_threads";
import { callerOf } from "../client/caller";
import { runPromise } from "../client/run-promise";
import type { AnyApp } from "../definition/app";
import { durationToMs } from "../duration";
import type { CheckObserver } from "./check";
import { checkDeployWith, withDigest } from "./check";
import { readsOf } from "./reader";
import { reportText } from "./report";
import type {
  CheckDeployOptions,
  DeployCheck,
  DeployCheckClient,
} from "./types";

/**
 * The options of {@link runCheckDeploy}.
 *
 * @example
 * ```ts
 * import type { RunCheckDeployOptions } from "@strait/ts/node";
 *
 * const options: RunCheckDeployOptions = { unchecked: "warn", timeout: "5s" };
 * ```
 */
export interface RunCheckDeployOptions extends CheckDeployOptions {
  /**
   * What a run that could not be checked does: `"fail"` gives exit code 1, and `"warn"` only prints it. A run that breaks
   * always gives 1. Default `"fail"`.
   */
  readonly unchecked?: "fail" | "warn" | undefined;
}

const BEAT_MS = 100;
/** How long the process may do nothing but run code, beside the timeout of a run. */
const GRACE_MS = 2000;
const NAMES_BYTES = 1024;

/** The places in the shared numbers: the beat, whether to stop, and the length of the names. */
const BEAT = 0;
const STOP = 1;
const LENGTH = 2;

/** The thread: it sees the beat of the main thread stop, says on which runs, and ends the process. */
const WATCHDOG = `
const { workerData } = require("node:worker_threads");
const { writeSync } = require("node:fs");
const numbers = new Int32Array(workerData.numbers);
let last = -1;
let since = Date.now();
while (Atomics.load(numbers, ${STOP}) === 0) {
  Atomics.wait(numbers, ${STOP}, 0, ${BEAT_MS});
  const beat = Atomics.load(numbers, ${BEAT});
  if (beat !== last) {
    last = beat;
    since = Date.now();
  } else if (Date.now() - since > workerData.limit) {
    const names = Buffer.from(new Uint8Array(workerData.names).slice(0, Atomics.load(numbers, ${LENGTH}))).toString();
    writeSync(2, "The deploy check was stopped: the code of a workflow blocks the process. Runs at work: " + (names || "none") + "\\n");
    process.kill(process.pid, "SIGKILL");
  }
}
`;

/** Watches this process from a thread until `stop`. A loop with no end stops every timer here, but not the thread. */
const watch = (
  limit: number
): CheckObserver & { readonly stop: () => void } => {
  const numbers = new Int32Array(new SharedArrayBuffer(12));
  const names = new Uint8Array(new SharedArrayBuffer(NAMES_BYTES));
  const thread = new Worker(WATCHDOG, {
    eval: true,
    execArgv: [],
    workerData: { numbers: numbers.buffer, names: names.buffer, limit },
  });
  thread.unref();
  const beat = setInterval(() => Atomics.add(numbers, BEAT, 1), BEAT_MS);
  beat.unref();
  const running = new Set<string>();
  const tell = () => {
    const text = new TextEncoder()
      .encode([...running].join(", "))
      .slice(0, NAMES_BYTES);
    names.set(text);
    Atomics.store(numbers, LENGTH, text.length);
  };
  return {
    started: (runId) => {
      running.add(runId);
      tell();
    },
    stopped: (runId) => {
      running.delete(runId);
      tell();
    },
    stop: () => {
      clearInterval(beat);
      Atomics.store(numbers, STOP, 1);
      Atomics.notify(numbers, STOP);
    },
  };
};

/**
 * Runs `checkDeploy` as a step of CI: prints the project, the environment and each run that is not `ok`, and sets the
 * exit code of the process. The code is 0 only when no run breaks and every run was checked, or `unchecked` is `"warn"`.
 *
 * It is 1 until the check has ended, so workflow code that ends the process cannot make the check pass. Code that blocks
 * the process, such as a loop with no end, is stopped after `timeout` and 2 seconds: the process then ends with the ids
 * of the runs it was at.
 *
 * @example
 * ```ts
 * // check-deploy.ts, run by CI before the deploy: bun check-deploy.ts
 * import { createClient } from "@strait/ts";
 * import { runCheckDeploy } from "@strait/ts/node";
 * import { app } from "./app";
 *
 * await runCheckDeploy(createClient(), app);
 * // ends also when the app left a connection open
 * process.exit();
 * ```
 */
export const runCheckDeploy = async (
  client: DeployCheckClient,
  app: AnyApp,
  options?: RunCheckDeployOptions
): Promise<DeployCheck> => {
  const caller = callerOf(runCheckDeploy);
  const before = process.exitCode;
  const ended: { passed: boolean } = { passed: false };
  process.exitCode = 1;
  process.on("exit", () => {
    if (!ended.passed) {
      process.exitCode = 1;
    }
  });
  const watchdog = watch((durationToMs(options?.timeout) ?? 10_000) + GRACE_MS);
  let check: DeployCheck;
  try {
    check = await runPromise(
      withDigest(checkDeployWith(readsOf(client), app, options, watchdog)),
      caller
    );
  } finally {
    watchdog.stop();
  }
  // biome-ignore lint/suspicious/noConsole: the report of a CI step goes to its log
  console.log(reportText(check));
  ended.passed =
    check.result === "ok" ||
    (check.result === "not_checked" && options?.unchecked === "warn");
  if (ended.passed) {
    process.exitCode = before ?? 0;
  }
  return check;
};
