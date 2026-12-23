/**
 * Starts the conformance app, or registers it: `bun main.ts start` and `bun main.ts register`. Configured only by
 * the environment; see the README.
 */
import { createClient, defineApp, register } from "@strait/ts";
import { createWorker } from "@strait/ts/worker";
import { serve as bunServe } from "bun";
import { crashSwitch, makeFetch, workflowsFor } from "./app";
import type { Config } from "./config";
import { CRASH_EXIT_CODE, configError, readConfig } from "./config";
import { jobs } from "./jobs";

const log = (message: string, data: Record<string, unknown> = {}) => {
  process.stdout.write(
    `${JSON.stringify({ at: new Date().toISOString(), message, ...data })}\n`
  );
};

/** Exits the process at once, as a crash would: no drain, no answer to the call. */
const crash = (step: string) => {
  log("crash switch fired", { step, exitCode: CRASH_EXIT_CODE });
  process.exit(CRASH_EXIT_CODE);
};

const required = (value: string | undefined, name: string): string => {
  if (value === undefined) {
    throw configError(`${name} is not set: the conformance app needs it.`);
  }
  return value;
};

/** Starts the worker, when the mode says so, and resolves once the gateway sent `connected`. */
const startWorker = async (config: Config, onSaved: (step: string) => void) => {
  const worker = createWorker({
    jobs,
    workflows: workflowsFor(config.codeVersion, onSaved),
    apiKey: required(config.apiKey, "STRAIT_API_KEY"),
    address: required(config.workerAddress, "STRAIT_WORKER_ADDR"),
    apiUrl: config.apiUrl,
    signingSecret: config.signingSecret,
    codeVersion: config.codeVersion,
    onNotice: (notice) => log("worker notice", { notice }),
  });
  await worker.start();
  process.on("SIGTERM", () => {
    worker.drain().catch(() => undefined);
  });
  worker.closed.then(
    () => {
      log("worker closed");
      process.exit(0);
    },
    (error: unknown) => {
      log("worker failed", { error: String(error) });
      process.exit(1);
    }
  );
};

/**
 * Starts the app. In serve mode the HTTP server carries `serve()`; in worker mode the worker connects first, so
 * `/healthz` answers only once the gateway took the registration.
 */
const start = async (config: Config) => {
  const onSaved = crashSwitch(config.crashAfter, crash);
  if (config.mode === "serve") {
    required(config.signingSecret, "STRAIT_SIGNING_SECRET");
  } else {
    await startWorker(config, onSaved);
  }
  const server = bunServe({
    port: config.port,
    fetch: makeFetch(config, onSaved),
  });
  if (config.mode === "serve") {
    process.on("SIGTERM", () => {
      server.stop(true);
      process.exit(0);
    });
  }
  log("conformance app ready", {
    mode: config.mode,
    codeVersion: config.codeVersion,
    port: server.port,
    url: config.publicUrl,
    crashAfter: config.crashAfter ?? null,
  });
};

const registerApp = async (config: Config) => {
  if (config.mode === "worker") {
    log(
      "nothing to register: a worker registers its jobs, workflows and code version when it connects"
    );
    return;
  }
  const client = createClient({
    apiUrl: required(config.apiUrl, "STRAIT_API_URL"),
    apiKey: required(config.apiKey, "STRAIT_API_KEY"),
  });
  const app = defineApp({
    jobs,
    workflows: workflowsFor(config.codeVersion, () => undefined),
  });
  const result = await register(client, app, {
    url: config.publicUrl,
    codeVersion: config.codeVersion,
    signingSecret: required(config.signingSecret, "STRAIT_SIGNING_SECRET"),
  });
  log("registered", { result });
};

const command = process.argv[2] ?? "start";
try {
  const config = readConfig();
  if (command === "start") {
    await start(config);
  } else if (command === "register") {
    await registerApp(config);
  } else {
    throw configError(`Unknown command "${command}": use start or register.`);
  }
} catch (error) {
  log("conformance app failed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
}
