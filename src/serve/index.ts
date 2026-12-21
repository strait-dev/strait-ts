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
  Schema,
} from "effect";
import { Digest } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import type { Verified } from "../verify";
import {
  SignatureRefusal,
  VerifierLive,
  verifyRequest as verifyRequestEffect,
} from "../verify";
import type { AnyServeJob, ServeConfig } from "./job-call";
import { handle } from "./job-call";
import { refuseWorkflowCall } from "./workflow-call";

export {
  SIGNATURE_TOLERANCE_SECONDS,
  SignatureRefusal,
  type SignatureRefusalReason,
  type Verified,
} from "../verify";
export type { AnyServeJob, JobContext, ServeJob } from "./job-call";
export { type DeclaredError, DeclaredErrorTypeId } from "./protocol";

/** Options of {@link serve}. */
export type ServeOptions = {
  /** The jobs this endpoint runs. A call is routed by `?strait_job=<slug>` in the URL, then by `X-Job-Id`. */
  readonly jobs: readonly AnyServeJob[];
  /**
   * The endpoint signing secret, or a list during a rotation: a call signed with any of them is accepted.
   * Left out, `STRAIT_SIGNING_SECRET` is read. With neither, `serve()` throws, except when `NODE_ENV` is
   * `development`: then it logs a warning and accepts unsigned calls.
   */
  readonly secret?: string | readonly string[] | undefined;
  /** The Strait API, for large values. Left out, `STRAIT_API_URL` is read, then `https://api.strait.dev`. */
  readonly apiUrl?: string | undefined;
};

/**
 * `serve()` could not start. `code` is stable and `message` says the fix.
 *
 * @example
 * ```ts
 * import { serve, ServeConfigError } from "@strait/ts/serve";
 *
 * try {
 *   serve({ jobs: [] });
 * } catch (error) {
 *   if (error instanceof ServeConfigError) console.error(error.code); // "strait.missing_secret"
 * }
 * ```
 */
export class ServeConfigError extends Schema.TaggedError<
  ServeConfigError,
  { readonly brand: unique symbol }
>()("ServeConfigError", {
  code: Schema.Literals(["strait.missing_secret", "strait.duplicate_job"]),
  message: Schema.String,
}) {}

/** The services of the core: WebCrypto for the MAC and SHA-256, and fetch for the run API. */
const ServeLive = Layer.mergeAll(
  VerifierLive,
  Digest.layerWebCrypto,
  FetchHttpClient.layer
);

const secretConfig = Config.option(Config.String("STRAIT_SIGNING_SECRET"));
const environmentConfig = Config.option(Config.String("NODE_ENV"));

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
        return yield* new ServeConfigError({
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
    return yield* new ServeConfigError({
      code: "strait.missing_secret",
      message:
        "serve() has no endpoint signing secret. Pass serve({ secret }) or set STRAIT_SIGNING_SECRET to the secret shown for the endpoint in Strait. Only with NODE_ENV=development does serve() start without one.",
    });
  },
  // An environment that cannot be read never turns the signature check off.
  Effect.catchTag("ConfigError", () =>
    Effect.fail(
      new ServeConfigError({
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
        new ServeConfigError({
          code: "strait.duplicate_job",
          message: `serve({ jobs }) has two jobs with the slug "${job.slug}". Give each job its own slug.`,
        })
      );
    }
    seen.add(job.slug);
  }
  return Effect.void;
};

/** Builds the config once, or throws the {@link ServeConfigError} that stops the host from starting. */
const configOf = (options: ServeOptions): ServeConfig => {
  const exit = Effect.runSyncExit(
    Effect.gen(function* () {
      yield* checkJobs(options.jobs);
      const secrets = yield* resolveSecrets(options.secret);
      return {
        jobs: options.jobs,
        secrets,
        apiUrl: options.apiUrl,
        workflowCall: refuseWorkflowCall,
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
    new ServeConfigError({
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
 * resolves to the verified facts, or rejects with a {@link SignatureRefusal} that says why. It reads the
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
          catch: () => SignatureRefusal.of("bad_signature"),
        })
      );
      return yield* verifyRequestEffect(
        { headers: request.headers, body },
        typeof secret === "string" ? [secret] : secret
      );
    })
  );
