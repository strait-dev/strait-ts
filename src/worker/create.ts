/**
 * `createWorker`, the Promise API of the worker. It reads its settings from options and the
 * environment, builds the layers of the Effect core and runs it.
 *
 * @module
 */
import type { Transport } from "@connectrpc/connect";
import {
  Cause,
  Config,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Random,
  Redacted,
} from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

import { version as SDK_VERSION } from "../../package.json";
import { BUNDLE_FILE, processCodeVersion } from "../node/code-version";
import { NodeFileLayer } from "../node/node-fs";
import { checkTools } from "../tools/catalog";
import type { AnyTool } from "../tools/define";
import type { WorkerJob } from "./call";
import { connectGatewayLink, makeConnectLink } from "./connect";
import type { WorkerError } from "./errors";
import { configError } from "./errors";
import { GatewayLink } from "./link";
import { Limits } from "./protocol";
import { runContextFor } from "./run-context";
import { httpWorkerValues } from "./values";
import type {
  ReconnectConfig,
  WorkerConfig,
  WorkerNotice,
  WorkerRuntime,
} from "./worker";
import { DEFAULT_RECONNECT, makeWorker } from "./worker";
import { noWorkflows } from "./workflow";

const DEFAULT_API_URL = "https://api.strait.dev";
const DEFAULT_SLOTS = 8;
const DEFAULT_HEARTBEAT_MS = 10_000;
const DEFAULT_DRAIN_MS = 30_000;

/**
 * Options of {@link createWorker}. Every setting has a default or an environment variable.
 *
 * @example
 * ```ts
 * import type { WorkerOptions } from "@strait/ts/worker"
 *
 * const options: WorkerOptions = { jobs: [], queues: ["default"], slots: 4 }
 * ```
 */
export interface WorkerOptions {
  /** The gateway, such as `grpc.strait.dev:443`, or `localhost:50051` for a local server. Default: `STRAIT_WORKER_ADDR`. */
  readonly address?: string | undefined;
  /** The API key, with the `workers:connect` scope. Default: `STRAIT_API_KEY`. */
  readonly apiKey?: string | undefined;
  /** The REST API, for large values and the run API. Default: `STRAIT_API_URL`, then `STRAIT_BASE_URL`, then `https://api.strait.dev`. */
  readonly apiUrl?: string | undefined;
  /**
   * The build of the code the worker runs, registered with its jobs, workflows and tools. Default:
   * `STRAIT_CODE_VERSION`, else `sha256:` and the hex of `.strait/bundle.json` in the working folder when
   * `writeBundle()` wrote one. A workflow call for another code version is answered `version_gone`.
   */
  readonly codeVersion?: string | undefined;
  /** How long `drain()` waits for calls before it stops them. Default: 30 000. */
  readonly drainTimeoutMs?: number | undefined;
  /** Default: 10 000. */
  readonly heartbeatIntervalMs?: number | undefined;
  /** The host name the worker reports. Default: `HOSTNAME`. */
  readonly hostname?: string | undefined;
  /** The jobs the worker runs; it registers their slugs and gets runs of no other job. */
  readonly jobs?: readonly WorkerJob[] | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
  /** A name for people. Default: the worker id. */
  readonly name?: string | undefined;
  /** Hears what the worker should tell a person: an upgrade notice, a message the gateway refused. */
  readonly onNotice?: ((notice: WorkerNotice) => void) | undefined;
  /** The queues the worker takes calls from. Default: `["default"]`. */
  readonly queues?: readonly string[] | undefined;
  /** The reconnect curve. Default: 250 ms doubling to 30 s, jitter 25%, no attempt limit. */
  readonly reconnect?: Partial<ReconnectConfig> | undefined;
  /** The endpoint signing secret of the jobs, or several while one rotates. Default: `STRAIT_SIGNING_SECRET`. Unset accepts unsigned calls. */
  readonly signingSecret?: string | readonly string[] | undefined;
  /** How many calls the worker runs at once, 1 to 1024. Default: 8. */
  readonly slots?: number | undefined;
  /** The typed tools the worker serves, from `defineTool`; checked at start and sent as the catalog. */
  readonly tools?: readonly AnyTool[] | undefined;
  /** A Connect transport in place of gRPC to `address`, for a proxy or a test gateway. */
  readonly transport?: Transport | undefined;
  /** Unique among live workers of the project. Default: the host name and a random suffix. */
  readonly workerId?: string | undefined;
}

/**
 * A worker started by {@link createWorker}.
 *
 * @example
 * ```ts
 * import { createWorker, type WorkerHandle } from "@strait/ts/worker";
 *
 * const worker: WorkerHandle = createWorker({ jobs: [] });
 * await worker.start();
 * process.on("SIGTERM", () => void worker.drain());
 * ```
 */
export interface WorkerHandle {
  /** Resolves when the worker stopped by `drain` or `stop`; rejects with the {@link WorkerError} that stopped it. */
  readonly closed: Promise<void>;
  /** Asks for no new calls, lets the running ones end and stops; resolves when stopped. */
  readonly drain: () => Promise<void>;
  /** Connects and resolves once the gateway accepted the registration; rejects with a {@link WorkerError}. */
  readonly start: () => Promise<void>;
  /** Stops at once; running calls are aborted and Strait gives them to another attempt. */
  readonly stop: () => Promise<void>;
}

const envString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value.trim() !== ""))
  );

const ENCODER = new TextEncoder();

const secretsOf = (
  option: string | readonly string[] | undefined
): readonly string[] => {
  if (option === undefined) {
    return [];
  }
  const list = typeof option === "string" ? [option] : option;
  return list.filter((secret) => secret !== "");
};

const jobsBySlug = (
  list: readonly WorkerJob[]
): Effect.Effect<Map<string, WorkerJob>, WorkerError> => {
  const jobs = new Map<string, WorkerJob>();
  for (const job of list) {
    if (jobs.has(job.slug)) {
      return Effect.fail(
        configError(
          `Two jobs have the slug "${job.slug}"`,
          "Give each job of the worker its own slug"
        )
      );
    }
    jobs.set(job.slug, job);
  }
  return Effect.succeed(jobs);
};

/** The given worker id, or `<hostname>-<random hex>`; at most {@link Limits.idBytes} bytes. */
const workerIdOf = Effect.fn("workerIdOf")(function* (
  given: string | undefined,
  hostname: string
) {
  const suffix = (yield* Random.nextIntBetween(0, 0xff_ff_ff_ff))
    .toString(16)
    .padStart(8, "0");
  const workerId =
    given ?? `${hostname === "" ? "worker" : hostname}-${suffix}`;
  if (ENCODER.encode(workerId).length > Limits.idBytes) {
    return yield* configError(
      `The worker id is longer than ${Limits.idBytes} bytes`,
      "Pass a shorter workerId"
    );
  }
  return workerId;
});

/** `given`, or else the environment variable `name` when it is set and not blank. */
const orEnv = (given: string | undefined, name: string) =>
  given === undefined
    ? envString(name).pipe(Effect.map(Option.getOrUndefined))
    : Effect.succeed(given);

const apiUrlFromEnv = Effect.gen(function* () {
  const apiUrl = yield* envString("STRAIT_API_URL");
  const baseUrl = yield* envString("STRAIT_BASE_URL");
  return Option.getOrElse(
    Option.orElse(apiUrl, () => baseUrl),
    () => DEFAULT_API_URL
  );
});

const slotsOf = (slots: number): Effect.Effect<number, WorkerError> =>
  Number.isInteger(slots) && slots >= 1 && slots <= Limits.credits
    ? Effect.succeed(slots)
    : Effect.fail(
        configError(
          `slots is ${slots}`,
          `Pass slots as a whole number from 1 to ${Limits.credits}`
        )
      );

const configFromEnv = Effect.fn("configFrom")(function* (
  options: WorkerOptions
) {
  const apiKey = yield* orEnv(options.apiKey, "STRAIT_API_KEY");
  if (apiKey === undefined || apiKey === "") {
    return yield* configError(
      "The worker has no API key",
      "Set STRAIT_API_KEY, or pass apiKey, to a key with the workers:connect scope"
    );
  }
  const address = yield* orEnv(options.address, "STRAIT_WORKER_ADDR");
  if (address === undefined && options.transport === undefined) {
    return yield* configError(
      "The worker has no gateway address",
      "Set STRAIT_WORKER_ADDR, or pass address, such as localhost:50051 for a local server"
    );
  }
  const apiUrl = options.apiUrl ?? (yield* apiUrlFromEnv);
  const secrets = secretsOf(
    options.signingSecret ?? (yield* orEnv(undefined, "STRAIT_SIGNING_SECRET"))
  );
  const slots = yield* slotsOf(options.slots ?? DEFAULT_SLOTS);
  const jobs = yield* jobsBySlug(options.jobs ?? []);
  const tools = yield* checkTools(options.tools ?? [], new Set(jobs.keys()));
  const codeVersion =
    options.codeVersion ??
    (yield* processCodeVersion(BUNDLE_FILE).pipe(
      Effect.map(Option.getOrElse(() => "")),
      Effect.catchTag("StraitError", (error) =>
        Effect.fail(
          configError(
            error.message,
            "Write .strait/bundle.json again with writeBundle(), or pass codeVersion"
          )
        )
      )
    ));
  const hostname = (yield* orEnv(options.hostname, "HOSTNAME")) ?? "";
  const workerId = yield* workerIdOf(options.workerId, hostname);
  const config: WorkerConfig = {
    workerId,
    name: options.name ?? workerId,
    queues: options.queues ?? ["default"],
    slots,
    hostname,
    metadata: options.metadata ?? {},
    sdkVersion: SDK_VERSION,
    jobs,
    tools: tools.byName,
    ...(tools.byName.size === 0 ? {} : { toolCatalog: tools.catalog }),
    codeVersion,
    secrets: secrets.map((secret) => Redacted.make(secret)),
    runContext: runContextFor(apiUrl),
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS,
    drainTimeoutMs: options.drainTimeoutMs ?? DEFAULT_DRAIN_MS,
    reconnect: { ...DEFAULT_RECONNECT, ...options.reconnect },
    onNotice: options.onNotice ?? (() => undefined),
  };
  const key = Redacted.make(apiKey);
  const link =
    options.transport === undefined
      ? connectGatewayLink({ address: address ?? "", apiKey: key })
      : Layer.succeed(
          GatewayLink,
          makeConnectLink({ transport: options.transport, apiKey: key })
        );
  const layer = Layer.mergeAll(
    link,
    httpWorkerValues(apiUrl).pipe(
      Layer.provide([FetchHttpClient.layer, Digest.layerWebCrypto])
    ),
    Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
    noWorkflows
  );
  return { config, layer };
});

const configFrom = (options: WorkerOptions) =>
  configFromEnv(options).pipe(
    Effect.catchTag("ConfigError", (error) =>
      Effect.fail(
        configError(
          `The environment could not be read (${error.message})`,
          "Check the STRAIT_ environment variables of the worker"
        )
      )
    )
  );

const settle = <A>(exit: Exit.Exit<A, WorkerError>): Promise<A> =>
  Exit.isSuccess(exit)
    ? Promise.resolve(exit.value)
    : Promise.reject(Cause.squash(exit.cause));

/**
 * Creates a worker: a long-running process that holds a stream to Strait and runs the calls of its
 * jobs. Nothing connects until `start()`. A bad key or a protocol version the gateway refuses stops it
 * with a {@link WorkerError}; it does not retry forever.
 *
 * @example
 * ```ts
 * import { createWorker } from "@strait/ts/worker"
 *
 * const worker = createWorker({
 *   jobs: [{ slug: "send-receipt", run: async (input: { orderId: string }) => ({ sent: input.orderId }) }],
 * })
 * await worker.start()
 * process.on("SIGTERM", () => void worker.drain())
 * ```
 */
export const createWorker = (options: WorkerOptions = {}): WorkerHandle => {
  const ready = Deferred.makeUnsafe<WorkerRuntime, WorkerError>();
  const program = Effect.scoped(
    Effect.gen(function* () {
      // The code version may come from .strait/bundle.json: read it with the Node file layer.
      const files = yield* Layer.build(
        Layer.merge(NodeFileLayer, Digest.layerWebCrypto)
      );
      const { config, layer } = yield* configFrom(options).pipe(
        Effect.provide(files)
      );
      const services = yield* Layer.build(layer);
      const worker = yield* makeWorker(config).pipe(Effect.provide(services));
      yield* Deferred.succeed(ready, worker);
      yield* worker.done;
    })
  ).pipe(Effect.tapError((error) => Deferred.fail(ready, error)));

  const closedDeferred = Deferred.makeUnsafe<void, WorkerError>();
  const closed = Effect.runPromiseExit(Deferred.await(closedDeferred)).then(
    settle
  );
  // `closed` may never be read; a rejection nobody awaits must not end the process.
  closed.catch(() => undefined);

  let fiber: Fiber.Fiber<void, WorkerError> | undefined;
  const run = (): Fiber.Fiber<void, WorkerError> => {
    if (fiber === undefined) {
      const started = Effect.runFork(program);
      fiber = started;
      Effect.runFork(
        Fiber.await(started).pipe(
          Effect.flatMap((exit) =>
            Deferred.done(
              closedDeferred,
              Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
                ? Exit.void
                : exit
            )
          )
        )
      );
      return started;
    }
    return fiber;
  };

  return {
    start: () => {
      run();
      return Effect.runPromiseExit(
        Deferred.await(ready).pipe(
          Effect.flatMap((worker) => worker.registered)
        )
      ).then(settle);
    },
    drain: () =>
      fiber === undefined
        ? Promise.resolve()
        : Effect.runPromiseExit(
            Deferred.await(ready).pipe(Effect.flatMap((worker) => worker.drain))
          ).then(settle),
    stop: () =>
      fiber === undefined
        ? Promise.resolve()
        : Effect.runPromise(Fiber.interrupt(fiber)),
    closed,
  };
};
