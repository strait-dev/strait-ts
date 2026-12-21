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
} from "effect";
import { Digest } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import type { Verified } from "../verify";
import {
  SignatureRefusal as SignatureRefusalClass,
  VerifierLive,
  verifyRequest as verifyRequestEffect,
} from "../verify";
import { ServeConfigError as ServeConfigErrorClass } from "./errors";
import type { AnyServeJob, ServeConfig } from "./job-call";
import { handle } from "./job-call";
import { refuseWorkflowCallFor } from "./workflow-call";

export { ServeConfigError, SignatureRefusal } from "../errors";
export {
  SIGNATURE_TOLERANCE_SECONDS,
  type SignatureRefusalReason,
  type Verified,
} from "../verify";
export type { AnyServeJob, JobContext, ServeJob } from "./job-call";
export { type DeclaredError, DeclaredErrorTypeId } from "./protocol";

/**
 * Options of {@link serve}.
 *
 * @example
 * ```ts
 * import { serve, type ServeOptions } from "@strait/ts/serve";
 *
 * const options: ServeOptions = { jobs: [], secret: [process.env.NEW_SECRET ?? "", process.env.OLD_SECRET ?? ""] };
 * export const POST = serve(options);
 * ```
 */
export type ServeOptions = {
  /** The jobs this endpoint runs. A call is routed by `?strait_job=<slug>` in the URL, then by `X-Job-Id`. */
  readonly jobs: readonly AnyServeJob[];
  /**
   * The endpoint signing secret, or a list during a rotation: a call signed with any of them is accepted.
   * Left out, `STRAIT_SIGNING_SECRET` is read. With neither, `serve()` throws, except when `NODE_ENV` is
   * `development`: then it logs a warning and accepts unsigned calls.
   */
  readonly secret?: string | readonly string[] | undefined;
  /**
   * The Strait API, for large values and for the run API of a job (`ctx.data`, checkpoints, memory). Left out,
   * `STRAIT_API_URL` is read, then `STRAIT_BASE_URL`, then `https://api.strait.dev`.
   */
  readonly apiUrl?: string | undefined;
  /**
   * The code version of this deploy, such as the one `writeBundle()` gives. Left out, `STRAIT_CODE_VERSION` is
   * read. A workflow call for another code version is refused as `version_gone` with this one, so Strait moves the
   * run on or holds it as the workflow's `version_gone_policy` says.
   */
  readonly codeVersion?: string | undefined;
};

/** The services of the core: WebCrypto for the MAC and SHA-256, and fetch for the run API. */
const ServeLive = Layer.mergeAll(
  VerifierLive,
  Digest.layerWebCrypto,
  FetchHttpClient.layer
);

const secretConfig = Config.option(Config.String("STRAIT_SIGNING_SECRET"));
const environmentConfig = Config.option(Config.String("NODE_ENV"));
const codeVersionConfig = Config.option(Config.String("STRAIT_CODE_VERSION"));

/** A code version, as `protocol/workflow/v1/schemas/definitions.json` gives it. */
const CODE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,127}$/u;

const resolveCodeVersion = Effect.fn("strait.serve.resolveCodeVersion")(
  function* (given: string | undefined) {
    const codeVersion =
      given ??
      Option.getOrUndefined(
        Option.filter(yield* codeVersionConfig, (value) => value !== "")
      );
    if (codeVersion !== undefined && !CODE_VERSION.test(codeVersion)) {
      return yield* new ServeConfigErrorClass({
        code: "strait.invalid_code_version",
        message: `The code version "${codeVersion.slice(0, 140)}" is not valid. Use 1 to 128 letters, digits and ._:+/@-, starting with a letter or a digit, such as the sha256: hash writeBundle() gives.`,
      });
    }
    return codeVersion;
  },
  Effect.catchTag("ConfigError", () => Effect.succeed(undefined))
);

const resolveSecrets = Effect.fn("strait.serve.resolveSecrets")(
  function* (secret: ServeOptions["secret"]) {
    let given: string[] | undefined;
    if (typeof secret === "string") {
      given = [secret];
    } else if (secret !== undefined) {
      given = [...secret];
    }
    if (given !== undefined) {
      if (given.length === 0 || given.some((each) => each.length === 0)) {
        return yield* new ServeConfigErrorClass({
          code: "strait.missing_secret",
          message:
            "serve({ secret }) was given an empty secret. Pass the endpoint signing secret shown in Strait, or a list of non-empty secrets during a rotation.",
        });
      }
      return given;
    }
    const fromEnv = Option.filter(
      yield* secretConfig,
      (value) => value.length > 0
    );
    if (Option.isSome(fromEnv)) {
      return [fromEnv.value];
    }
    if (Option.getOrUndefined(yield* environmentConfig) === "development") {
      yield* Effect.logWarning(
        "STRAIT SIGNATURE CHECK IS OFF: serve() has no signing secret and NODE_ENV is development, so it runs calls that nobody signed. Set STRAIT_SIGNING_SECRET before you deploy; outside development serve() refuses to start without it."
      );
      return;
    }
    return yield* new ServeConfigErrorClass({
      code: "strait.missing_secret",
      message:
        "serve() has no endpoint signing secret. Pass serve({ secret }) or set STRAIT_SIGNING_SECRET to the secret shown for the endpoint in Strait. Only with NODE_ENV=development does serve() start without one.",
    });
  },
  // An environment that cannot be read never turns the signature check off.
  Effect.catchTag("ConfigError", () =>
    Effect.fail(
      new ServeConfigErrorClass({
        code: "strait.missing_secret",
        message:
          "serve() could not read STRAIT_SIGNING_SECRET or NODE_ENV from the environment. Pass serve({ secret }) with the endpoint signing secret shown in Strait.",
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

/** Builds the config once, or throws the `ServeConfigError` that stops the host from starting. */
const configOf = (options: ServeOptions): ServeConfig => {
  const exit = Effect.runSyncExit(
    Effect.gen(function* () {
      yield* checkJobs(options.jobs);
      const secrets = yield* resolveSecrets(options.secret);
      const codeVersion = yield* resolveCodeVersion(options.codeVersion);
      return {
        jobs: options.jobs,
        secrets,
        apiUrl: options.apiUrl,
        workflowCall: refuseWorkflowCallFor(codeVersion),
      } satisfies ServeConfig;
    }).pipe(
      // The environment as it is when serve() is built, not as it was when the process first read it.
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv()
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
 * Builds the handler of an HTTP endpoint that runs `jobs` when Strait calls it. Each call is verified
 * (HMAC-SHA256 on WebCrypto, within 300 seconds) before any job code runs; a call that does not verify
 * gets 401 and its body is never echoed. The job gets the decoded input and a {@link JobContext} with the
 * run's idempotency key; its return value is the answer, as is. The job is stopped at `Strait-Deadline`.
 * A thrown declared error is answered as `application/vnd.strait.error+json`, so Strait records its type
 * and its retry choice.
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
export const serve = (
  options: ServeOptions
): ((request: Request) => Promise<Response>) => {
  const config = configOf(options);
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
      const body = new Uint8Array(
        // A body that cannot be read cannot be checked against its signature.
        yield* Effect.tryPromise({
          try: () => request.arrayBuffer(),
          catch: () => SignatureRefusalClass.of("bad_signature"),
        })
      );
      return yield* verifyRequestEffect(
        { headers: request.headers, body },
        typeof secret === "string" ? [secret] : secret
      );
    })
  );
