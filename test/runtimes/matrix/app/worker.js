/**
 * The worker of the runtime matrix, as a customer runs one: a process with `createWorker`, configured by the
 * environment, that `run()` drains on SIGTERM. The same file runs on Node, Bun and Deno. It prints one `APP <word> <run id>`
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

const refunds = new Map();

// A cleanup that fails on its first try. "release" is registered first, so it runs last.
const refund = defineWorkflow(
  {
    slug: "refund-order",
    retry: { maxAttempts: 3, backoff: "fixed", initialDelay: "1s" },
  },
  async (_input, step, ctx) => {
    await step.defer("release", () => log("release", ctx.runId));
    await step.defer("refund", () => {
      const tried = (refunds.get(ctx.runId) ?? 0) + 1;
      refunds.set(ctx.runId, tried);
      log("refund", tried, ctx.runId);
      if (tried === 1) {
        throw new Error("the bank did not answer");
      }
    });
    return "ordered";
  }
);

const worker = createWorker({
  transport,
  slots: 8,
  heartbeatInterval: Number(process.env.MATRIX_HEARTBEAT_MS ?? "10000"),
  reconnect: { initialDelay: 50, maxDelay: 300, jitter: 0 },
  workflows: [double, refund],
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

const running = worker.run();
await worker.start();
log("connected");
await running;
log("closed");
