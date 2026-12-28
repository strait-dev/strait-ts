/**
 * `createWorker`, the Promise API of the worker. It reads its settings from options and the
 * environment, builds the layers of the Effect core and runs it.
 *
 * @module
 */
import type { Transport } from "@connectrpc/connect";
import {
  Cause,
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Random,
  Redacted,
  Result,
} from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { version as SDK_VERSION } from "../../package.json";
import type { OptionsFor } from "../definition/app";
import { workflowSettingsBody } from "../definition/settings";
import type { Duration } from "../duration";
import type { LoggerOption } from "../log/logger";
import { makeLog } from "../log/logger";
import {
  definitionsCodeVersion,
  definitionsOf,
  knownCodeVersion,
} from "../register/code-version";
import { checkCodeVersion } from "../register/request";
import { allowHttpFromEnv, apiUrlFromEnv, envString } from "../strait-env";
import { checkTools } from "../tools/catalog";
import type { AnyTool } from "../tools/define";
import { workflowsBySlug } from "../workflow/authoring/engine";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { streamWorkflowCalls } from "../workflow/intake/stream";
import type { WorkerJob } from "./call";
import {
  connectGatewayLink,
  makeConnectLink,
  parseWorkerAddress,
} from "./connect";
import type { WorkerError } from "./errors";
import { configError } from "./errors";
import { GatewayLink } from "./link";
import { Limits } from "./protocol";
import type { ReconnectConfig } from "./reconnect";
import { runWorker } from "./run";
import { runContextFor } from "./run-context";
import {
  checkApiKey,
  checkApiUrl,
  checkQueues,
  checkRenamed,
  checkSigningSecret,
  drainTimeoutOf,
  heartbeatOf,
  JOB_SECRET,
  reconnectOf,
  WORKER_SECRET,
} from "./settings";
import type { WorkerValues } from "./values";
import { httpWorkerValues } from "./values";
import type { WorkerConfig, WorkerNotice, WorkerRuntime } from "./worker";
import { makeWorker, stoppedEarly } from "./worker";
import { noWorkflows } from "./workflow";

const DEFAULT_SLOTS = 8;
const DEFAULT_HEARTBEAT: Duration = "10s";
const DEFAULT_DRAIN: Duration = "30s";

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
  /** The gateway, such as `strait.example.com:50051`, or `localhost:50051` for a local server. Default: `STRAIT_WORKER_ADDR`. */
  readonly address?: string | undefined;
  /**
   * Allows plain `http://` for a gateway and a REST API that are not local, such as `http://strait:50051` in a private
   * network. The API key then travels without encryption. Default: `STRAIT_ALLOW_HTTP`, else `false`.
   */
  readonly allowHttp?: boolean | undefined;
  /** The API key, with the `workers:connect` scope. Default: `STRAIT_API_KEY`. */
  readonly apiKey?: string | undefined;
  /** The REST API, for large values and the run API. Default: `STRAIT_API_URL`, then `STRAIT_BASE_URL`. Without any, the worker does not start. */
  readonly apiUrl?: string | undefined;
  /**
   * The build of the code the worker runs, registered with its jobs, workflows and tools. Default, the rule of
   * `serve()`: `STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`,
   * `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the
   * canonical JSON of the job and workflow definitions. A workflow call for another code version is answered
   * `version_gone`.
   */
  readonly codeVersion?: string | undefined;
  /** How long `drain()` waits for calls before it stops them. Default: `"30s"`. */
  readonly drainTimeout?: Duration | undefined;
  /** How often the worker reports its free slots. Default: `"10s"`. */
  readonly heartbeatInterval?: Duration | undefined;
  /** The host name the worker reports. Default: `HOSTNAME`. */
  readonly hostname?: string | undefined;
  /** The jobs the worker runs; it registers their slugs and gets runs of no other job. */
  readonly jobs?: readonly WorkerJob[] | undefined;
  /**
   * Where the worker logs: a level for the console, a function that gets each {@link LogEntry}, or `false` for silence.
   * Default: the console from level `"info"`, as text on a terminal and as one JSON object per line elsewhere. The
   * worker logs when it connects and loses its connection, and each failed attempt with the message and the stack of
   * its error. Known secrets, inputs, outputs and headers are never in a line.
   */
  readonly logger?: LoggerOption | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;
  /** A name for people. Default: the worker id. */
  readonly name?: string | undefined;
  /**
   * Hears what the worker should tell a person: an upgrade notice, a message the gateway refused. The log has them too;
   * `logger: false` with `onNotice` gives you the notices only.
   */
  readonly onNotice?: ((notice: WorkerNotice) => void) | undefined;
  /** The queues the worker takes calls from. Default: `["default"]`. */
  readonly queues?: readonly string[] | undefined;
  /** The reconnect curve. Default: 250 ms doubling to 30 s, jitter 25%, no attempt limit. */
  readonly reconnect?: ReconnectConfig | undefined;
  /** The endpoint signing secret of the jobs, or several while one rotates. Default: `STRAIT_SIGNING_SECRET`. Unset accepts unsigned calls and says so once in the log. */
  readonly signingSecret?: string | readonly string[] | undefined;
  /** How many calls the worker runs at once, 1 to 1024. Default: 8. */
  readonly slots?: number | undefined;
  /** The typed tools the worker serves, from `defineTool`; checked at start and sent as the catalog. */
  readonly tools?: readonly AnyTool[] | undefined;
  /** A Connect transport in place of gRPC to `address`, for a proxy or a test gateway. */
  readonly transport?: Transport | undefined;
  /** Unique among live workers of the project. Default: the host name and a random suffix. */
  readonly workerId?: string | undefined;
  /**
   * The signing secret of workers, or several while one rotates. With it the worker runs only the workflow calls that
   * Strait signed, and refuses every other. It needs Strait server 2.1.0 or later. It is not the secret of jobs (`signingSecret`). Default:
   * `STRAIT_WORKER_SIGNING_SECRET`. Unset, workflow calls are not checked.
   */
  readonly workerSigningSecret?: string | readonly string[] | undefined;
  /**
   * The workflows the worker runs, of either API flavor, registered with the code version. The worker gets the calls
   * of their runs; a call of another code version is answered `version_gone`.
   */
  readonly workflows?: readonly AnyWorkflow[] | undefined;
}

/**
 * A worker started by {@link createWorker}.
 *
 * @example
 * ```ts
 * import { createWorker, type WorkerHandle } from "@strait/ts/worker";
 *
 * const worker: WorkerHandle = createWorker({ jobs: [] });
 * await worker.run();
 * ```
 */
export interface WorkerHandle {
  /** Resolves when the worker stopped by `drain` or `stop`; rejects with the {@link WorkerError} that stopped it. */
  readonly closed: Promise<void>;
  /**
   * Asks for no new calls, lets the running ones end and stops; resolves when stopped. Without a connection it ends
   * when no call runs and no result waits, at the latest after `drainTimeout`.
   */
  readonly drain: () => Promise<void>;
  /**
   * Runs the worker as the whole process: starts it, drains it on SIGTERM and SIGINT, and resolves when it stopped. A
   * second signal ends the process at once, with exit code 143 or 130.
   *
   * It never rejects. After a drain the exit code is 0. An error that stops the worker is in the log and makes the exit
   * code 1; `closed` has it too. Code after `run()` has 5 seconds, for example to close a database: then the process
   * ends, also when a call ignored its signal. When your own code called `drain` or `stop`, the process goes on.
   */
  readonly run: () => Promise<void>;
  /**
   * Connects and resolves once the gateway accepted the registration; rejects with a {@link WorkerError}, also when
   * `stop` or `drain` ended the worker before it was ever connected (`worker_stopped`).
   */
  readonly start: () => Promise<void>;
  /** Stops at once; running calls are aborted and Strait gives them to another attempt. */
  readonly stop: () => Promise<void>;
}

const ENCODER = new TextEncoder();

const secretsOf = (
  option: string | readonly string[] | undefined
): readonly string[] => {
  if (option === undefined) {
    return [];
  }
  const list = typeof option === "string" ? [option] : option;
  return list.filter((secret) => secret.trim() !== "");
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

/** Secrets of the environment the worker may not use, but that must not be in its log. */
const envSecrets = Effect.gen(function* () {
  const found = yield* Effect.all([
    envString("STRAIT_API_KEY"),
    envString("STRAIT_SIGNING_SECRET"),
    envString("STRAIT_WORKER_SIGNING_SECRET"),
  ]);
  return found.flatMap(Option.toArray);
});

/** The secrets in the options, for a log before the settings were read. */
const givenSecrets = (options: WorkerOptions): readonly string[] => [
  ...(options.apiKey === undefined ? [] : [options.apiKey]),
  ...secretsOf(options.signingSecret),
  ...secretsOf(options.workerSigningSecret),
];

/** The secrets of a setting: the option, or else its environment variable. A test signs nothing and has none. */
const signingSecrets = Effect.fnUntraced(function* (
  setting: typeof JOB_SECRET,
  given: string | readonly string[] | undefined,
  edges: WorkerEdges | undefined
) {
  yield* checkSigningSecret(setting, given);
  const secrets =
    edges === undefined
      ? secretsOf(given ?? (yield* orEnv(undefined, setting.variable)))
      : [];
  return secrets.map((secret) => Redacted.make(secret));
});

/** The workflows of the worker, or {@link noWorkflows} when it has none. */
const workflowsOf = (
  list: readonly AnyWorkflow[] | undefined,
  codeVersion: string,
  apiUrl: string
) => {
  if (list === undefined || list.length === 0) {
    return Effect.succeed(noWorkflows);
  }
  const workflows = workflowsBySlug(list);
  if (Result.isFailure(workflows)) {
    return Effect.fail(
      configError(
        `Two workflows have the slug "${workflows.failure}"`,
        "Give each workflow of the worker its own slug"
      )
    );
  }
  return Effect.succeed(
    streamWorkflowCalls({
      workflows: workflows.success,
      settings: new Map(
        list.map(({ description, settings, slug }) => [
          slug,
          { description, ...workflowSettingsBody(settings, slug) },
        ])
      ),
      codeVersion,
      apiUrl,
    }).pipe(Layer.provide([FetchHttpClient.layer, Digest.layerWebCrypto]))
  );
};

const slotsOf = (slots: number): Effect.Effect<number, WorkerError> =>
  Number.isInteger(slots) && slots >= 1 && slots <= Limits.credits
    ? Effect.succeed(slots)
    : Effect.fail(
        configError(
          `slots is ${slots}`,
          `Pass slots as a whole number from 1 to ${Limits.credits}`
        )
      );

/** The API key, and the gateway to connect to unless a transport is given. */
const accessOf = Effect.fn("accessOf")(function* (
  options: WorkerOptions,
  edges: WorkerEdges | undefined,
  allowHttp: boolean
) {
  const apiKey = yield* orEnv(options.apiKey, "STRAIT_API_KEY");
  if (apiKey === undefined || apiKey === "") {
    return yield* configError(
      "The worker has no API key",
      "Set STRAIT_API_KEY, or pass apiKey, to a key with the workers:connect scope"
    );
  }
  yield* checkApiKey(apiKey);
  const address = yield* orEnv(options.address, "STRAIT_WORKER_ADDR");
  if (
    address === undefined &&
    options.transport === undefined &&
    edges === undefined
  ) {
    return yield* configError(
      "The worker has no gateway address",
      "Set STRAIT_WORKER_ADDR, or pass address, such as localhost:50051 for a local server"
    );
  }
  const gateway =
    options.transport === undefined && edges === undefined
      ? yield* Effect.fromResult(parseWorkerAddress(address ?? "", allowHttp))
      : undefined;
  return { apiKey, gateway };
});

/**
 * What a test puts in the place of Strait: the gateway, the run API of each call and the large values. The calls of a
 * test are not signed, so no secret is read.
 *
 * @internal
 */
export interface WorkerEdges {
  readonly link: Layer.Layer<GatewayLink>;
  readonly runContext: WorkerConfig["runContext"];
  readonly values: Layer.Layer<WorkerValues>;
}

const allowHttpOf = ({ allowHttp }: WorkerOptions) =>
  allowHttp === undefined ? allowHttpFromEnv : Effect.succeed(allowHttp);

const configFromEnv = Effect.fn("configFrom")(function* (
  options: WorkerOptions,
  edges: WorkerEdges | undefined
) {
  yield* checkRenamed(options);
  const allowHttp = yield* allowHttpOf(options);
  const { apiKey, gateway } = yield* accessOf(options, edges, allowHttp);
  const apiUrl = yield* checkApiUrl(
    options.apiUrl ?? Option.getOrUndefined(yield* apiUrlFromEnv),
    allowHttp
  );
  const secrets = yield* signingSecrets(
    JOB_SECRET,
    options.signingSecret,
    edges
  );
  const workerSecrets = yield* signingSecrets(
    WORKER_SECRET,
    options.workerSigningSecret,
    edges
  );
  const slots = yield* slotsOf(options.slots ?? DEFAULT_SLOTS);
  const jobs = yield* jobsBySlug(options.jobs ?? []);
  const tools = yield* checkTools(options.tools ?? [], new Set(jobs.keys()));
  // The rule of serve(): the option, STRAIT_CODE_VERSION or the host's commit; else the hash of the definitions,
  // which the workflow module's own version comes before.
  const known = yield* knownCodeVersion(options.codeVersion);
  const codeVersion = yield* Option.match(known, {
    onNone: () => Effect.succeed(""),
    onSome: (version) =>
      Effect.try({
        try: () => checkCodeVersion(version),
        catch: () =>
          configError(
            `The code version "${version}" is not one Strait takes`,
            "Use letters, digits and . _ : + / @ - only, at most 128 characters"
          ),
      }),
  });
  const workflows = yield* workflowsOf(options.workflows, codeVersion, apiUrl);
  const definitionsVersion = yield* definitionsOf({
    jobs: [...jobs.values()],
    workflows: options.workflows,
  }).pipe(
    Effect.flatMap(definitionsCodeVersion),
    Effect.mapError((error) =>
      configError(error.message, "Give each job a slug and a JSON-ready schema")
    )
  );
  const hostname = (yield* orEnv(options.hostname, "HOSTNAME")) ?? "";
  const workerId = yield* workerIdOf(options.workerId, hostname);
  const config: WorkerConfig = {
    workerId,
    name: options.name ?? workerId,
    address: gateway,
    logger: options.logger,
    knownSecrets: [apiKey, ...(yield* envSecrets)].map((secret) =>
      Redacted.make(secret)
    ),
    queues: yield* checkQueues(options.queues ?? ["default"]),
    slots,
    hostname,
    metadata: options.metadata ?? {},
    sdkVersion: SDK_VERSION,
    jobs,
    tools: tools.byName,
    ...(tools.byName.size === 0 ? {} : { toolCatalog: tools.catalog }),
    codeVersion,
    definitionsVersion,
    secrets,
    workerSecrets,
    runContext: edges?.runContext ?? runContextFor(apiUrl, allowHttp),
    heartbeatIntervalMs: yield* heartbeatOf(
      options.heartbeatInterval ?? DEFAULT_HEARTBEAT
    ),
    drainTimeoutMs: yield* drainTimeoutOf(
      options.drainTimeout ?? DEFAULT_DRAIN
    ),
    reconnect: yield* reconnectOf(options.reconnect ?? {}),
    onNotice: options.onNotice ?? (() => undefined),
  };
  const key = Redacted.make(apiKey);
  const link =
    options.transport === undefined
      ? connectGatewayLink({ address: gateway ?? "", allowHttp, apiKey: key })
      : Layer.succeed(
          GatewayLink,
          makeConnectLink({ transport: options.transport, apiKey: key })
        );
  const layer = Layer.mergeAll(
    edges?.link ?? link,
    edges?.values ??
      httpWorkerValues(apiUrl).pipe(
        Layer.provide([FetchHttpClient.layer, Digest.layerWebCrypto])
      ),
    Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
    workflows
  );
  return { config, layer };
});

const configFrom = (options: WorkerOptions, edges: WorkerEdges | undefined) =>
  configFromEnv(options, edges).pipe(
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
 * jobs. Nothing connects until `run()` or `start()`. A bad key or a protocol version the gateway refuses stops it
 * with a {@link WorkerError}; it does not retry forever.
 *
 * @example
 * ```ts
 * import { createWorker } from "@strait/ts/worker"
 *
 * const worker = createWorker({
 *   jobs: [{ slug: "send-receipt", run: async (input: { orderId: string }) => ({ sent: input.orderId }) }],
 * })
 * await worker.run()
 * ```
 */
export const createWorker = <
  const Jobs extends readonly object[] = readonly WorkerJob[],
  const Workflows extends readonly object[] = readonly AnyWorkflow[],
>(
  options?: OptionsFor<Jobs, Workflows, WorkerOptions>
): WorkerHandle =>
  // The mistakes of OnlyTheirKind are for the compiler: past it, only the options are left.
  workerOn((options ?? {}) as WorkerOptions, undefined);

/** A worker on the given edges, or on the real ones. @internal */
export const workerOn = (
  settings: WorkerOptions,
  edges: WorkerEdges | undefined
): WorkerHandle => {
  const ready = Deferred.makeUnsafe<WorkerRuntime, WorkerError>();
  // Once the worker is built, it logs the error that stops it.
  let built = false;
  const program = Effect.scoped(
    Effect.gen(function* () {
      // The code version may be the hash of the definitions: SHA-256 on WebCrypto.
      const digest = yield* Layer.build(Digest.layerWebCrypto);
      const { config, layer } = yield* configFrom(settings, edges).pipe(
        Effect.provide(digest),
        // The environment as it is when the worker starts, not as it was when the process first read it.
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv()
        )
      );
      const services = yield* Layer.build(layer);
      const worker = yield* makeWorker(config).pipe(Effect.provide(services));
      built = true;
      yield* Deferred.succeed(ready, worker);
      yield* worker.done;
    })
  ).pipe(
    Effect.tapError((error) => Deferred.fail(ready, error)),
    // stop() may come before the worker is built, and start() waits for it.
    Effect.ensuring(Effect.suspend(() => Deferred.fail(ready, stoppedEarly())))
  );

  const closedDeferred = Deferred.makeUnsafe<void, WorkerError>();
  const closed = Effect.runPromiseExit(Deferred.await(closedDeferred)).then(
    settle
  );
  // `closed` may never be read; a rejection nobody awaits must not end the process.
  closed.catch(() => undefined);

  let fiber: Fiber.Fiber<void, WorkerError> | undefined;
  const forked = (): Fiber.Fiber<void, WorkerError> => {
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

  const start = (): Promise<void> => {
    forked();
    return Effect.runPromiseExit(
      Deferred.await(ready).pipe(Effect.flatMap((worker) => worker.registered))
    ).then(settle);
  };
  const drain = (): Promise<void> =>
    fiber === undefined
      ? Promise.resolve()
      : Effect.runPromiseExit(
          Deferred.await(ready).pipe(Effect.flatMap((worker) => worker.drain))
        ).then(settle);

  let running: Promise<void> | undefined;
  return {
    start,
    drain,
    run: () => {
      running ??= runWorker({
        start,
        drain,
        closed,
        saysWhy: () => built,
        log: makeLog(settings.logger, () => givenSecrets(settings)),
      });
      return running;
    },
    stop: () =>
      fiber === undefined
        ? Promise.resolve()
        : Effect.runPromise(Fiber.interrupt(fiber)),
    closed,
  };
};
