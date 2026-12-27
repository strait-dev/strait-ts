// `worker.run()` as a customer runs it: a process of its own, on Node and on Bun, and on Deno when it is installed,
// that real signals end. The matrix (`test/runtimes/worker-matrix.test.ts`) drains the packed SDK on every runtime.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Code } from "@connectrpc/connect";
import { build, sleep, which } from "bun";
import { ErrorCode } from "../../src/worker/_generated/worker/v1/worker_pb";
import type { AppProcess } from "../runtimes/matrix/app";
import { startProcess } from "../runtimes/matrix/app";
import { deno } from "../runtimes/matrix/runtimes";
import { WorkerCell } from "../runtimes/matrix/worker-cases";
import { goldenServer } from "./fake-gateway";

const folder = mkdtempSync(join(tmpdir(), "strait-run-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const built = await build({
  entrypoints: [new URL("./run-process.ts", import.meta.url).pathname],
  target: "node",
  format: "esm",
  outdir: folder,
  naming: "worker.mjs",
});
if (!built.success) {
  throw new AggregateError(built.logs, "the worker process did not bundle");
}

const node = which("node");
const RUNTIMES = [
  ...(node === null ? [] : [{ name: "Node", command: [node] }]),
  { name: "Bun", command: [process.execPath] },
  ...(deno.command === undefined
    ? []
    : [{ name: "Deno", command: deno.command }]),
];

/** Longer than the time in which two signals count as one. */
const LATER_MS = 900;
const AFTER_WITH_0 = /^APP after \d+ 0$/mu;

/** Waits until the process heard a first signal: a busy one hears it late. */
const heard = async (worker: AppProcess) => {
  const until = Date.now() + 5000;
  while (!worker.output().includes("takes no new calls")) {
    if (Date.now() > until) {
      throw new Error(`no signal was heard: ${worker.output()}`);
    }
    // biome-ignore lint/performance/noAwaitInLoops: polling the output of the process
    await sleep(5);
  }
};

const endOf = (worker: AppProcess, withinMs: number) =>
  Promise.race([
    worker.exited,
    sleep(withinMs).then(() => `still running after ${withinMs} ms`),
  ]);

// Each test has a gateway and a process of its own, which mostly wait.
describe.concurrent.each(RUNTIMES)("worker.run() on $name", ({ command }) => {
  const withWorker = async (
    env: Readonly<Record<string, string>>,
    use: (cell: WorkerCell, worker: AppProcess) => Promise<void>
  ) => {
    const cell = new WorkerCell(undefined);
    const port = await cell.listen();
    const worker = startProcess({ folder }, [...command, "worker.mjs"], {
      STRAIT_API_KEY: "sk_test_run",
      STRAIT_API_URL: "http://127.0.0.1:1",
      STRAIT_WORKER_ADDR: `http://localhost:${port}`,
      ...env,
    });
    cell.worker = worker;
    try {
      await use(cell, worker);
    } finally {
      worker.child.kill("SIGKILL");
      cell.close();
    }
  };

  const running = async (cell: WorkerCell, slug: string) => {
    await cell.accept(10_000);
    cell.assign(slug, {});
    await cell.process.printed("APP started");
  };

  const confirmDrain = async (cell: WorkerCell) => {
    await cell.stream.next("drain", 5000);
    cell.stream.send(goldenServer("drain_confirmed"));
  };

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    test(
      `${signal} lets the running call end, then the code after run() runs and the exit code is 0`,
      () =>
        withWorker({}, async (cell, worker) => {
          await running(cell, "slow");
          worker.child.kill(signal);
          // `npm run` sends the signal of the terminal a second time.
          await sleep(20);
          worker.child.kill(signal);
          await confirmDrain(cell);
          expect((await cell.result()).output).toBe("slow done");
          await cell.stream.workerClosed(5000);
          cell.stream.end();
          expect(await endOf(worker, 4000)).toBe(0);
          expect(worker.output()).toContain(
            `${signal}: the worker takes no new`
          );
          expect(worker.output()).toMatch(AFTER_WITH_0);
        }),
      20_000
    );
  }

  test(
    "a busy process that hears the second signal of npm late still lets the running call end",
    () =>
      withWorker({ RUN_MODE: "busy" }, async (cell, worker) => {
        await running(cell, "slow");
        worker.child.kill("SIGTERM");
        await sleep(20);
        worker.child.kill("SIGTERM");
        await confirmDrain(cell);
        expect((await cell.result()).output).toBe("slow done");
        await cell.stream.workerClosed(5000);
        cell.stream.end();
        expect(await endOf(worker, 4000)).toBe(0);
      }),
    20_000
  );

  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGINT", 130],
  ] as const) {
    test(
      `a second ${signal} ends the process at once with ${code}`,
      () =>
        withWorker({}, async (cell, worker) => {
          await running(cell, "deaf");
          worker.child.kill("SIGTERM");
          await heard(worker);
          await sleep(LATER_MS);
          expect(worker.child.exitCode).toBeNull();
          worker.child.kill(signal);
          expect(await endOf(worker, 4000)).toBe(code);
          expect(worker.output()).not.toContain("APP after");
        }),
      20_000
    );
  }

  test(
    "a call that ignores its signal is stopped after drainTimeout, and does not keep the process alive",
    () =>
      withWorker({ RUN_DRAIN_MS: "200" }, async (cell, worker) => {
        await running(cell, "deaf");
        worker.child.kill("SIGTERM");
        await confirmDrain(cell);
        await cell.stream.workerClosed(5000);
        cell.stream.end();
        await worker.printed("APP after");
        expect(await endOf(worker, 8000)).toBe(0);
        expect(worker.output()).toContain("longer than drainTimeout (200 ms)");
        expect(worker.output()).toContain("something keeps the process alive");
      }),
    20_000
  );

  test(
    "SIGTERM before the worker was ever connected ends the process with 0",
    () =>
      withWorker(
        { STRAIT_WORKER_ADDR: "http://127.0.0.1:1" },
        async (_cell, worker) => {
          await worker.printed('{"time"', 8000);
          worker.child.kill("SIGTERM");
          expect(await endOf(worker, 4000)).toBe(0);
        }
      ),
    20_000
  );

  test(
    "a refused key makes the exit code 1 and is logged once",
    () =>
      withWorker({}, async (cell, worker) => {
        const stream = await cell.gateway.nextStream(10_000);
        await stream.next("registration", 5000);
        stream.end({
          code: Code.Unauthenticated,
          detail: { code: ErrorCode.AUTH_FAILED, message: "no such key" },
        });
        expect(await endOf(worker, 4000)).toBe(1);
        expect(worker.output().split('"code":"auth_failed"').length - 1).toBe(
          1
        );
        expect(worker.output()).toContain("APP after 1 1");
      }),
    20_000
  );

  test(
    "a setting that is missing makes the exit code 1 and the log says which",
    () =>
      withWorker({ STRAIT_API_KEY: "" }, async (_cell, worker) => {
        expect(await endOf(worker, 8000)).toBe(1);
        expect(worker.output()).toContain("STRAIT_API_KEY");
        expect(
          worker.output().split('"code":"worker_config_invalid"').length - 1
        ).toBe(1);
      }),
    20_000
  );

  test(
    "when the code stops the worker, the process goes on and the signals are its own again",
    () =>
      withWorker({ RUN_MODE: "stops-itself" }, async (cell, worker) => {
        await cell.accept(10_000);
        expect(await endOf(worker, 4000)).toBe(0);
        expect(worker.output()).toContain("APP after 0 0");
        expect(worker.output()).toContain("APP goes on");
      }),
    20_000
  );
});
