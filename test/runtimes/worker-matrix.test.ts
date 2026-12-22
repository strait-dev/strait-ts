// SDK-066: the worker of the packed SDK in a real process on Node 22, 24 and 26, Bun and Deno, over real HTTP/2
// sockets, plain and with TLS.
import { afterAll, expect, test } from "bun:test";
import {
  eachAtMost,
  installApp,
  installedExports,
  matrixSkipped,
} from "./matrix/app";
import type { KnownFailure } from "./matrix/cases";
import { declareCell } from "./matrix/cases";
import { bun, deno, nodes } from "./matrix/runtimes";
import { runWorkerCell, WORKER_CASES } from "./matrix/worker-cases";

/** The list may only get shorter. */
const KNOWN_FAILURES: readonly KnownFailure[] = [];

const app = matrixSkipped === undefined ? await installApp() : undefined;
afterAll(() => app?.remove());

const cells = await eachAtMost(
  5,
  [...nodes, bun, deno].flatMap((runtime) => [
    { runtime, tls: false },
    { runtime, tls: true },
  ]),
  async ({ runtime, tls }) => ({
    row: "SDK-066",
    name: `${runtime.name}, ${tls ? "TLS" : "plain"}`,
    runtime,
    reports:
      app === undefined || runtime.command === undefined
        ? undefined
        : await runWorkerCell(app, runtime.command, tls),
  })
);

test.skipIf(app === undefined)(
  "SDK-066: the matrix runs the packed SDK, not src/",
  () => {
    const { targets, missing } = installedExports(
      app as NonNullable<typeof app>
    );
    expect(targets.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
    expect(targets.filter((target) => target.includes("/src/"))).toEqual([]);
  }
);

for (const cell of cells) {
  declareCell(cell, WORKER_CASES, KNOWN_FAILURES, matrixSkipped);
}
