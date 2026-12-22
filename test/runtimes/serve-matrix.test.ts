// SDK-034 and SDK-035: `serve()` of the packed SDK in real host processes, over real sockets: Express, Fastify and Hono
// on Node 22, 24 and 26, Bun.serve, Deno.serve, and Hono and the Cloudflare adapter where they run.
import { afterAll } from "bun:test";
import {
  bundleWorker,
  eachAtMost,
  installApp,
  matrixSkipped,
} from "./matrix/app";
import type { KnownFailure } from "./matrix/cases";
import { declareCell } from "./matrix/cases";
import type { Runtime } from "./matrix/runtimes";
import { bun, deno, nodes } from "./matrix/runtimes";
import { runServeCell, SERVE_CASES } from "./matrix/serve-cases";

/** The list may only get shorter. */
const KNOWN_FAILURES: readonly KnownFailure[] = [
  {
    // The parser takes Fastify's default bodyLimit of 1 MiB; serve() reads calls up to 4 MiB.
    at: "src/serve/fastify.ts:122",
    cell: /^Fastify/u,
    case: "a body of 3 MiB, under the call limit, is read",
  },
];

const app = matrixSkipped === undefined ? await installApp() : undefined;
afterAll(() => app?.remove());

/** Miniflare runs workerd from a Node program. */
const miniflareHost: Runtime = nodes.at(-1) ?? bun;

interface Host {
  readonly args: () => Promise<readonly string[]>;
  readonly name: string;
  readonly row: string;
  readonly runtime: Runtime;
}

const file = (name: string) => () => Promise.resolve([name]);
const workerd = (entry: string) => async () =>
  app === undefined ? [] : ["host-workerd.js", await bundleWorker(app, entry)];

const hosts: readonly Host[] = [
  ...nodes.flatMap((runtime) => [
    {
      row: "SDK-007",
      name: `Express, ${runtime.name}`,
      runtime,
      args: file("host-express.js"),
    },
    {
      row: "C6",
      name: `Fastify, ${runtime.name}`,
      runtime,
      args: file("host-fastify.js"),
    },
    {
      row: "SDK-035",
      name: `Hono, ${runtime.name}`,
      runtime,
      args: file("host-hono-node.js"),
    },
  ]),
  {
    row: "SDK-034",
    name: "Bun.serve",
    runtime: bun,
    args: file("host-bun.js"),
  },
  {
    row: "SDK-034",
    name: "Deno.serve",
    runtime: deno,
    args: file("host-deno.js"),
  },
  {
    row: "SDK-035",
    name: "Hono, Bun",
    runtime: bun,
    args: file("host-hono-bun.js"),
  },
  {
    row: "SDK-035",
    name: "Hono, Deno",
    runtime: deno,
    args: file("host-hono-deno.js"),
  },
  {
    row: "SDK-035",
    name: "Hono, workerd",
    runtime: miniflareHost,
    args: workerd("worker-hono.js"),
  },
  {
    row: "SDK-003",
    name: "Cloudflare adapter, workerd",
    runtime: miniflareHost,
    args: workerd("worker-cloudflare.js"),
  },
];

const cells = await eachAtMost(5, hosts, async (host) => ({
  ...host,
  reports:
    app === undefined || host.runtime.command === undefined
      ? undefined
      : await runServeCell(app, host.runtime.command, await host.args()),
}));

for (const cell of cells) {
  declareCell(cell, SERVE_CASES, KNOWN_FAILURES, matrixSkipped);
}
