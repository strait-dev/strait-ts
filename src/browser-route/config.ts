/**
 * The options of the browser route, checked once when it is made.
 *
 * @module
 */
import { Effect, Redacted } from "effect";
import type { SecureRandom } from "effect/crypto";
import type { HttpClient } from "effect/http";
import type { EffectClient } from "../client/client";
import { clientFromSettings } from "../client/client";
import { resolveSettings } from "../client/config";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { ClientSettings } from "../client/http";
import type { Log, LoggerOption } from "../log/logger";
import { makeLog } from "../log/logger";
import type { Calls, Target } from "../trigger/calls";
import { makeCalls, targetOf } from "../trigger/calls";

/** What `authorize` gets, with nothing said of its types. */
export interface AnyCall {
  readonly action: "read" | "trigger";
  readonly input: unknown;
  readonly request: Request;
  readonly runId?: string;
  readonly slug: string;
}

/** The options, with nothing said of their types: JavaScript may pass anything. */
interface AnyOptions {
  readonly allow?: unknown;
  readonly allowHttp?: boolean | undefined;
  readonly apiKey?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly authorize?: unknown;
  readonly logger?: LoggerOption | undefined;
  readonly maxBodyBytes?: unknown;
  readonly origins?: unknown;
}

/** A job or a workflow a browser may ask for. It always has an input schema. */
export interface AllowedTarget extends Target {
  readonly input: NonNullable<Target["input"]>;
}

/** The route, ready to answer. */
export interface RouteConfig {
  readonly allowed: ReadonlyMap<string, AllowedTarget>;
  readonly authorize: (call: AnyCall) => unknown;
  readonly calls: Calls;
  readonly client: EffectClient;
  readonly http: HttpClient.HttpClient;
  readonly log: Log;
  readonly maxBodyBytes: number;
  readonly origins: ReadonlySet<string>;
  readonly settings: ClientSettings;
  /** The slug of each job and workflow a run was read of, by its id, and when it was read: a job can get another slug. */
  readonly slugs: Map<string, { readonly at: number; readonly slug: string }>;
}

const DEFAULT_BODY_BYTES = 262_144;

const invalid = (field: string, what: string): StraitError =>
  straitError("strait.invalid_config", what, { field });

const allowedOf = Effect.fnUntraced(function* (allow: unknown) {
  if (!Array.isArray(allow) || allow.length === 0) {
    return yield* invalid(
      "allow",
      "createBrowserRoute() needs allow: the list of the jobs and workflows a browser may trigger and read"
    );
  }
  const allowed = new Map<string, AllowedTarget>();
  for (const definition of allow) {
    const target = yield* targetOf(definition, "allow").pipe(
      Effect.mapError(() =>
        invalid(
          "allow",
          "allow of createBrowserRoute() takes jobs of defineJob and workflows of defineWorkflow, not their slugs"
        )
      )
    );
    if (allowed.has(target.slug)) {
      return yield* invalid(
        "allow",
        `allow of createBrowserRoute() has two definitions with the slug "${target.slug}". A browser names one by its slug: give each its own`
      );
    }
    const { input } = target;
    if (input === undefined) {
      return yield* invalid(
        "allow",
        `allow of createBrowserRoute() has the ${target.kind} "${target.slug}", which has no input schema. Give it one: without it nothing checks what a browser sends`
      );
    }
    allowed.set(target.slug, { ...target, input });
  }
  return allowed;
});

const originsOf = Effect.fnUntraced(function* (origins: unknown) {
  if (origins === undefined) {
    return new Set<string>();
  }
  const list: readonly unknown[] = Array.isArray(origins) ? origins : [origins];
  const wrong = list.some(
    (origin) =>
      typeof origin !== "string" ||
      !URL.canParse(origin) ||
      new URL(origin).origin !== origin
  );
  if (wrong || !Array.isArray(origins)) {
    return yield* invalid(
      "origins",
      'origins of createBrowserRoute() is a list of origins with no path and no wildcard, such as ["https://app.example.com"]'
    );
  }
  return new Set(list.map(String));
});

/** Checks the options, and reads the API key and the URL they leave out from the environment. */
export const configOf = Effect.fn("strait.browserRoute.config")(function* (
  options: AnyOptions | undefined,
  http: HttpClient.HttpClient,
  random: SecureRandom.SecureRandom["Service"]
) {
  const given: AnyOptions = options ?? {};
  const allowed = yield* allowedOf(given.allow);
  const { authorize, maxBodyBytes = DEFAULT_BODY_BYTES } = given;
  if (typeof authorize !== "function") {
    return yield* invalid(
      "authorize",
      "createBrowserRoute() needs authorize: a function that returns true when the user of the request may trigger or read this run"
    );
  }
  if (!Number.isSafeInteger(maxBodyBytes) || Number(maxBodyBytes) < 1) {
    return yield* invalid(
      "maxBodyBytes",
      "maxBodyBytes of createBrowserRoute() is not a whole number of bytes, 1 or more"
    );
  }
  const settings = yield* resolveSettings({
    allowHttp: given.allowHttp,
    ...(given.apiKey === undefined ? {} : { apiKey: given.apiKey }),
    ...(given.apiUrl === undefined ? {} : { apiUrl: given.apiUrl }),
  });
  const client = clientFromSettings(settings, http, random);
  const secrets =
    settings.token === undefined ? [] : [Redacted.value(settings.token)];
  return {
    allowed,
    authorize: (call) => Reflect.apply(authorize, undefined, [call]),
    calls: makeCalls(client, random),
    client,
    http,
    log: makeLog(given.logger, () => secrets),
    maxBodyBytes: Number(maxBodyBytes),
    origins: yield* originsOf(given.origins),
    settings,
    slugs: new Map(),
  } satisfies RouteConfig as RouteConfig;
});
