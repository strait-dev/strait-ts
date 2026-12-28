/**
 * `serve()`: the handler of an HTTP endpoint that Strait calls to run jobs. It is one Web
 * `(Request) => Promise<Response>`, so it mounts as is on every host that speaks the Fetch API: Next.js
 * route handlers, Vercel Edge, Cloudflare Workers, Netlify, Hono, Bun and Deno. The other hosts have an
 * adapter that only builds the `Request` from the raw bytes: `@strait/ts/serve/lambda`, `/express`,
 * `/fastify`, `/next-pages`, `/sveltekit` and `/cloudflare` (for secrets in `env`).
 *
 * @module
 */
import {
  Config,
  ConfigProvider,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Result,
} from "effect";
import { Digest } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import type { OptionsFor } from "../definition/app";
import type { Log, LoggerOption } from "../log/logger";
import { makeLog } from "../log/logger";
import {
  definitionsCodeVersion,
  definitionsOf,
  environmentOf,
  knownCodeVersion,
} from "../register/code-version";
import type { DefinitionsDocument } from "../register/definitions";
import { renamedOption } from "../renamed";
import { API_URL_HINT, allowHttpFromEnv, apiUrlFromEnv } from "../strait-env";
import type { Verified } from "../verify";
import {
  SignatureRefusal as SignatureRefusalClass,
  VerifierLive,
  verifyRequest as verifyRequestEffect,
} from "../verify";
import { workflowsBySlug } from "../workflow/authoring/engine";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { WorkflowCode } from "../workflow/core/call";
import { httpIntake } from "../workflow/intake/http";
import { readAtMost } from "./body";
import { hostBuildOrigin } from "./describe";
import { ServeConfigError as ServeConfigErrorClass } from "./errors";
import type { AnyServeJob, ServeConfig } from "./job-call";
import { handle } from "./job-call";
import { Limit } from "./protocol";
import { refuseWorkflowCallFor } from "./workflow-call";

export { ServeConfigError, SignatureRefusal } from "../errors";
export type { LogEntry, LoggerOption } from "../log/logger";
export {
  SIGNATURE_TOLERANCE_SECONDS,
  type SignatureRefusalReason,
  type Verified,
} from "../verify";
export type { AnyServeJob, ServeJob } from "./job-call";

/**
 * Options of {@link serve}.
 *
 * @example
 * ```ts
 * import { serve, type ServeOptions } from "@strait/ts/serve";
 *
 * const options: ServeOptions = { jobs: [], signingSecret: [process.env.NEW_SECRET ?? "", process.env.OLD_SECRET ?? ""] };
 * export const POST = serve(options);
 * ```
 */
export type ServeOptions = {
  /**
   * Allows plain `http://` for a host that is not local, such as `http://strait:8080` in a private network. The run
   * token then travels without encryption. Default: `STRAIT_ALLOW_HTTP`, else `false`.
   */
  readonly allowHttp?: boolean | undefined;
  /** The jobs this endpoint runs. A call is routed by `?strait_job=<slug>` in the URL, then by `X-Job-Id`. */
  readonly jobs?: readonly AnyServeJob[] | undefined;
  /**
   * The workflows of this endpoint, of `defineWorkflow` in either API flavor. A workflow call
   * (content type `application/vnd.strait.workflow-call+json`) is routed by its slug, and the describe call and the
   * code version hash read its schemas and settings.
   */
  readonly workflows?: readonly AnyWorkflow[] | undefined;
  /**
   * The endpoint signing secret, or a list during a rotation: a call signed with any of them is accepted.
   * Left out, `STRAIT_SIGNING_SECRET` is read. With neither, `serve()` throws, except when `NODE_ENV` is
   * `development`: then it logs a warning and accepts unsigned calls.
   */
  readonly signingSecret?: string | readonly string[] | undefined;
  /**
   * The Strait API, for large values and for the run API of a job (`ctx.data`, checkpoints, memory). Left out,
   * `STRAIT_API_URL` is read, then `STRAIT_BASE_URL`. Without any, `serve({ workflows })` throws, and a job call that
   * needs the API fails with `strait.missing_api_url`.
   */
  readonly apiUrl?: string | undefined;
  /**
   * The code version of this deploy. Left out: `STRAIT_CODE_VERSION`, else the host's git commit
   * (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`,
   * `GITHUB_SHA`), else `sha256:` and the hex of the canonical JSON of the jobs and workflows. The worker follows the
   * same rule. A workflow call for another code version is refused as `version_gone` with this one, so Strait moves
   * the run on or holds it as the workflow's `version_gone_policy` says.
   */
  readonly codeVersion?: string | undefined;
  /**
   * The URL of this build, answered as it is by the describe call. Left out: the origin the host gives
   * (`VERCEL_URL`, `CF_PAGES_URL`, `DEPLOY_URL`, `RENDER_EXTERNAL_URL`) with the path the call came to, else `null`.
   */
  readonly url?: string | undefined;
  /**
   * The variables `serve()` reads (`STRAIT_SIGNING_SECRET`, `STRAIT_API_URL`, `STRAIT_ALLOW_HTTP`, `NODE_ENV`, `STRAIT_CODE_VERSION`, the
   * host's commit and URL). Default: the environment of the process. `toCloudflareHandler` passes the Worker's `env`.
   */
  readonly env?: Readonly<Record<string, unknown>> | undefined;
  /**
   * Where `serve()` logs: a level for the console, a function that gets each {@link LogEntry}, or `false` for silence.
   * Default: the console from level `"info"`, as text on a terminal and as one JSON object per line elsewhere. It logs
   * each failed attempt with the message and the stack of its error. Known secrets, inputs, outputs and headers are
   * never in a line.
   */
  readonly logger?: LoggerOption | undefined;
};

/** The services of the core: WebCrypto for the MAC and SHA-256, and fetch for the run API. */
const ServeLive = Layer.mergeAll(
  VerifierLive,
  Digest.layerWebCrypto,
  FetchHttpClient.layer
);

const secretConfig = Config.option(Config.String("STRAIT_SIGNING_SECRET"));
/** The secrets of the environment, to cut them out of the log. One that cannot be read is not known. */
const envSecrets = Effect.gen(function* () {
  const found = yield* Effect.all(
    [
      "STRAIT_API_KEY",
      "STRAIT_SIGNING_SECRET",
      "STRAIT_WORKER_SIGNING_SECRET",
    ].map((name) =>
      Config.option(Config.String(name)).pipe(
        Effect.orElseSucceed(() => Option.none<string>())
      )
    )
  );
  return found.flatMap(Option.toArray);
});
const environmentConfig = Config.option(Config.String("NODE_ENV"));
/** A code version, as `protocol/workflow/v1/schemas/definitions.json` gives it. */
const CODE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,127}$/u;

/**
 * The code version of this deploy, as an Effect worked out once: the option, the environment or the host's commit
 * when one is set (checked now, so a bad one stops `serve()` from starting), else the hash of the definitions on the
 * first call that needs it.
 */
const resolveCodeVersion = Effect.fn("strait.serve.resolveCodeVersion")(
  function* (given: string | undefined, definitions: DefinitionsDocument) {
    const known = yield* knownCodeVersion(given);
    if (Option.isNone(known)) {
      return yield* Effect.cached(
        definitionsCodeVersion(definitions).pipe(Effect.orDie)
      );
    }
    if (!CODE_VERSION.test(known.value)) {
      return yield* new ServeConfigErrorClass({
        code: "strait.invalid_code_version",
        message: `The code version "${known.value.slice(0, 140)}" is not valid. Use 1 to 128 letters, digits and ._:+/@-, starting with a letter or a digit.`,
      });
    }
    return yield* Effect.cached(Effect.succeed(known.value));
  }
);

const resolveDefinitions = (options: ServeOptions) =>
  definitionsOf({
    jobs: options.jobs,
    workflows: options.workflows,
  }).pipe(
    Effect.mapError(
      (error) =>
        new ServeConfigErrorClass({
          code: "strait.invalid_workflow",
          message: `serve({ workflows }) has a workflow Strait cannot register. ${error.message}`,
        })
    )
  );

const resolveSecrets = Effect.fn("strait.serve.resolveSecrets")(
  function* (secret: ServeOptions["signingSecret"], log: Log) {
    let given: string[] | undefined;
    if (typeof secret === "string") {
      given = [secret];
    } else if (secret !== undefined) {
      given = [...secret];
    }
    if (given !== undefined) {
      if (given.length === 0 || given.some((each) => each.trim() === "")) {
        return yield* new ServeConfigErrorClass({
          code: "strait.missing_secret",
          message:
            "serve({ signingSecret }) was given an empty secret. Pass the signing secret of the endpoint, the one that register gives to Strait, or a list of non-empty secrets during a rotation.",
        });
      }
      return given;
    }
    const fromEnv = Option.filter(
      yield* secretConfig,
      (value) => value.trim() !== ""
    );
    if (Option.isSome(fromEnv)) {
      return [fromEnv.value];
    }
    if (Option.getOrUndefined(yield* environmentConfig) === "development") {
      log({
        level: "warn",
        event: "unsigned_calls",
        message:
          "STRAIT SIGNATURE CHECK IS OFF: serve() has no signing secret and NODE_ENV is development, so it runs calls that nobody signed. Set STRAIT_SIGNING_SECRET before you deploy; outside development serve() refuses to start without it.",
      });
      return;
    }
    return yield* new ServeConfigErrorClass({
      code: "strait.missing_secret",
      message:
        "serve() has no endpoint signing secret. Pass serve({ signingSecret }) or set STRAIT_SIGNING_SECRET to the signing secret of the endpoint, the one that register gives to Strait. Only with NODE_ENV=development does serve() start without one.",
    });
  },
  // An environment that cannot be read never turns the signature check off.
  Effect.catchTag("ConfigError", () =>
    Effect.fail(
      new ServeConfigErrorClass({
        code: "strait.missing_secret",
        message:
          "serve() could not read STRAIT_SIGNING_SECRET or NODE_ENV from the environment. Pass serve({ signingSecret }) with the signing secret of the endpoint, the one that register gives to Strait.",
      })
    )
  )
);

const checkJobs = (jobs: readonly AnyServeJob[]) => {
  const seen = new Set<string>();
  for (const job of jobs) {
    if (seen.has(job.slug)) {
      return Effect.fail(
        new ServeConfigErrorClass({
          code: "strait.duplicate_job",
          message: `serve({ jobs }) has two jobs with the slug "${job.slug}". Give each job its own slug.`,
        })
      );
    }
    seen.add(job.slug);
  }
  return Effect.void;
};

/** The code of each workflow by slug, or the error of two workflows with one slug. */
const workflowsOf = (workflows: readonly AnyWorkflow[]) => {
  // The types refuse it. 0.7 took a plain object with a slug and settings, which has no code to run.
  const plain = workflows.find(({ kind }) => kind !== "workflow");
  if (plain !== undefined) {
    return Effect.fail(
      new ServeConfigErrorClass({
        code: "strait.invalid_workflow",
        message: `serve({ workflows }) has "${plain.slug}", which is not a workflow of defineWorkflow. Since 0.8 its settings are options of defineWorkflow, so pass the workflow itself.`,
      })
    );
  }
  const codes = workflowsBySlug(workflows);
  return Result.isSuccess(codes)
    ? Effect.succeed(codes.success)
    : Effect.fail(
        new ServeConfigErrorClass({
          code: "strait.duplicate_workflow",
          message: `serve({ workflows }) has two workflows with the slug "${codes.failure}". Give each workflow its own slug.`,
        })
      );
};

/** The workflow call of the endpoint: the workflows that run here, or the refusal of a `serve()` without any. */
const workflowCallOf = Effect.fn("strait.serve.workflowCallOf")(function* (
  apiUrl: string | undefined,
  workflows: ReadonlyMap<string, WorkflowCode>,
  codeVersion: Effect.Effect<string, never, Digest.Digest>
) {
  if (workflows.size === 0) {
    return refuseWorkflowCallFor(codeVersion);
  }
  if (apiUrl === undefined) {
    return yield* new ServeConfigErrorClass({
      code: "strait.missing_api_url",
      message: `serve({ workflows }) has no API URL to save the steps at. Pass serve({ apiUrl }), or ${API_URL_HINT}.`,
    });
  }
  return httpIntake({ workflows, codeVersion, apiUrl });
});

/**
 * The API of the option, else of the environment `serve()` was given: a Worker has it in its bindings. An environment
 * that cannot be read stops only a `serve()` with workflows, which cannot work without the API.
 */
const resolveApiUrl = (given: string | undefined, required: boolean) =>
  given === undefined
    ? apiUrlFromEnv.pipe(
        Effect.map(Option.getOrUndefined),
        Effect.catchTag("ConfigError", () =>
          required
            ? Effect.fail(
                new ServeConfigErrorClass({
                  code: "strait.unreadable_environment",
                  message:
                    "serve() could not read STRAIT_API_URL or STRAIT_BASE_URL from the environment. Pass serve({ apiUrl }).",
                })
              )
            : Effect.succeed(undefined)
        )
      )
    : Effect.succeed(given);

/** Builds the config once, or throws the `ServeConfigError` that stops the host from starting. */
const configOf = (options: ServeOptions): ServeConfig => {
  const exit = Effect.runSyncExit(
    Effect.gen(function* () {
      const renamed = renamedOption("serve", options, "serve()");
      if (renamed !== undefined) {
        return yield* new ServeConfigErrorClass({
          code: "strait.invalid_config",
          message: `${renamed.what}. ${renamed.fix}.`,
        });
      }
      const jobs = options.jobs ?? [];
      yield* checkJobs(jobs);
      const knownSecrets = yield* envSecrets;
      const log = makeLog(options.logger, () => knownSecrets);
      const secrets = yield* resolveSecrets(options.signingSecret, log);
      knownSecrets.push(...(secrets ?? []));
      const runnable = yield* workflowsOf(options.workflows ?? []);
      const definitions = yield* resolveDefinitions(options);
      const codeVersion = yield* resolveCodeVersion(
        options.codeVersion,
        definitions
      );
      const hostOrigin = yield* hostBuildOrigin();
      const apiUrl = yield* resolveApiUrl(options.apiUrl, runnable.size > 0);
      const workflowCall = yield* workflowCallOf(apiUrl, runnable, codeVersion);
      const allowHttp = options.allowHttp ?? (yield* allowHttpFromEnv);
      return {
        allowHttp,
        jobs,
        secrets,
        apiUrl,
        workflowCall,
        codeVersion,
        definitions,
        url: options.url,
        hostOrigin: Option.getOrUndefined(hostOrigin),
        log,
        knownSecrets,
      } satisfies ServeConfig;
    }).pipe(
      // The environment as it is when serve() is built, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        environmentOf(options.env)
      )
    )
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  const error = Option.getOrUndefined(Exit.findErrorOption(exit));
  throw (
    error ??
    new ServeConfigErrorClass({
      code: "strait.missing_secret",
      message: "serve() could not start.",
    })
  );
};

/**
 * Builds the handler of an HTTP endpoint that runs `jobs` and `workflows` when Strait calls it. Each call is verified
 * (HMAC-SHA256 on WebCrypto, within 300 seconds) before any job code runs; a call that does not verify
 * gets 401 and its body is never echoed. The job gets the decoded input and a context with the
 * run's idempotency key; its return value is the answer, as is. The job is stopped at `Strait-Deadline`.
 * A thrown declared error is answered as `application/vnd.strait.error+json`, so Strait records its type
 * and its retry choice. A workflow call runs the steps of the workflow that are not saved yet, saves them, and
 * answers with the outcome of the call.
 *
 * @example
 * ```ts
 * // app/api/strait/route.ts (Next.js App Router, Vercel Node or Edge)
 * import { serve, type ServeJob } from "@strait/ts/serve";
 *
 * const sendEmail: ServeJob<{ readonly to: string }, { readonly sent: boolean }> = {
 *   slug: "send-email",
 *   run: async (input, ctx) => {
 *     await fetch("https://mail.example.com/send", {
 *       method: "POST",
 *       headers: { "Idempotency-Key": ctx.idempotencyKey },
 *       body: JSON.stringify({ to: input.to }),
 *       signal: ctx.signal,
 *     });
 *     return { sent: true };
 *   },
 * };
 *
 * export const POST = serve({ jobs: [sendEmail] });
 * ```
 */
export const serve = <
  const Jobs extends readonly object[] = readonly AnyServeJob[],
  const Workflows extends readonly object[] = readonly AnyWorkflow[],
>(
  options: OptionsFor<Jobs, Workflows, ServeOptions>
): ((request: Request) => Promise<Response>) => {
  // The mistakes of OnlyTheirKind are for the compiler: past it, only the options are left.
  const config = configOf(options as ServeOptions);
  const runtime = ManagedRuntime.make(ServeLive);
  return (request) => runtime.runPromise(handle(config, request));
};

const verifierRuntime = ManagedRuntime.make(VerifierLive);

/**
 * Verifies a request Strait signed, such as a webhook, with one secret or a list during a rotation. It
 * resolves to the verified facts, or rejects with a `SignatureRefusal` that says why. It reads the
 * body; pass a clone if you need the body afterwards.
 *
 * @example
 * ```ts
 * import { verifyRequest, SignatureRefusal } from "@strait/ts/serve";
 *
 * export async function POST(request: Request) {
 *   try {
 *     await verifyRequest(request.clone(), process.env.STRAIT_SIGNING_SECRET ?? "");
 *   } catch (error) {
 *     if (error instanceof SignatureRefusal) return new Response(error.code, { status: 401 });
 *     throw error;
 *   }
 *   return Response.json(await request.json());
 * }
 * ```
 */
export const verifyRequest = (
  request: Request,
  secret: string | readonly string[]
): Promise<Verified> =>
  verifierRuntime.runPromise(
    Effect.gen(function* () {
      // A body that cannot be read, or is larger than a call of Strait, cannot be checked against its signature.
      const body = yield* readAtMost(request, Limit.callBytes).pipe(
        Effect.mapError(() => SignatureRefusalClass.of("bad_signature"))
      );
      return yield* verifyRequestEffect(
        { headers: request.headers, body },
        typeof secret === "string" ? [secret] : secret
      );
    })
  );
