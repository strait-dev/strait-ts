/**
 * The worker of the runtime matrix, as a customer runs one: a process with `createWorker`, configured by the
 * environment, that drains on SIGTERM. The same file runs on Node, Bun and Deno. It prints one `APP <word> <run id>`
 * line per event, which the test waits for.
 */
import { readFileSync } from "node:fs";
import process from "node:process";
import { createGrpcTransport } from "@connectrpc/connect-node";
import { defineWorkflow } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import { Schema } from "effect";

const log = (...words) => console.log("APP", ...words);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const address = process.env.STRAIT_WORKER_ADDR;
const certificate = process.env.MATRIX_CERT;

// Node and Bun read NODE_EXTRA_CA_CERTS. The node:http2 of Deno reads neither that nor DENO_CERT nor --cert, so a
// private certificate goes to it through a transport.
const transport =
  globalThis.Deno !== undefined && certificate !== undefined
    ? createGrpcTransport({
        baseUrl: address,
        nodeOptions: { ca: readFileSync(certificate) },
      })
    : undefined;

const double = defineWorkflow(
  { slug: "double", input: Schema.Struct({ n: Schema.Number }) },
  async (input, step) => {
    const doubled = await step.run("double", () => {
      log("step", "double");
      return input.n * 2;
    });
    return { doubled };
  }
);

const worker = createWorker({
  transport,
  slots: 8,
  heartbeatIntervalMs: Number(process.env.MATRIX_HEARTBEAT_MS ?? "10000"),
  reconnect: { initialDelayMs: 50, maxDelayMs: 300, jitter: 0 },
  workflows: [double],
  jobs: [
    { slug: "echo", run: (input) => ({ echoed: input }) },
    {
      slug: "fail",
      run: () => {
        throw new Error("boom");
      },
    },
    {
      slug: "until-canceled",
      run: async (_input, ctx) => {
        log("started", ctx.runId);
        await new Promise((resolve) => {
          ctx.signal.addEventListener("abort", resolve, { once: true });
        });
        log("aborted", ctx.runId);
        return null;
      },
    },
    {
      slug: "slow",
      run: async (_input, ctx) => {
        log("started", ctx.runId);
        await pause(600);
        return "slow done";
      },
    },
  ],
});

worker.closed.then(
  () => log("closed"),
  (error) => {
    log("failed", error.code, error.message);
    process.exitCode = 1;
  }
);
process.on("SIGTERM", () => {
  log("sigterm");
  worker.drain();
});

await worker.start();
log("connected");
