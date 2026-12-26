/**
 * The code version of the running code, by one rule on `serve()`, on every runtime and on the worker:
 *
 * 1. the `codeVersion` option;
 * 2. `STRAIT_CODE_VERSION`;
 * 3. the git commit the host gives (`VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`,
 *    `RAILWAY_GIT_COMMIT_SHA`, `COMMIT_REF`, `GITHUB_SHA`, the first that is set);
 * 4. `sha256:` and the hex of the canonical JSON of the definitions: the jobs and workflows of
 *    {@link definitionsDocument}, every object with its keys sorted, no spaces.
 *
 * It needs no file system, so an edge runtime gets it too. Internal: the entries wrap it.
 *
 * @module
 */
import { Config, ConfigProvider, Effect, Option, Schema } from "effect";
import { Digest } from "effect/crypto";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { isStraitError } from "../job/context";
import type { DefinitionsDocument, DefinitionsInput } from "./definitions";
import {
  definitionsDocument,
  HOST_COMMIT_VARIABLES,
  sortedKeys,
} from "./definitions";
import { checkCodeVersion } from "./request";

const CanonicalJson = Schema.fromJsonString(Schema.Unknown);
const encodeCanonical = Schema.encodeEffect(CanonicalJson);

/** A variable that is set and not blank, trimmed. One that cannot be read is one that is not set. */
export const setVariable = Effect.fnUntraced(
  function* (name: string) {
    const value = yield* Config.option(Config.String(name));
    return Option.filter(
      Option.map(value, (text) => text.trim()),
      (text) => text !== ""
    );
  },
  Effect.orElseSucceed(() => Option.none<string>())
);

/**
 * The code version the option, `STRAIT_CODE_VERSION` or the host's git commit gives, or `None` when none of them
 * is set.
 */
export const knownCodeVersion = Effect.fn("strait.codeVersion.known")(
  function* (given: string | undefined) {
    if (given !== undefined && given !== "") {
      return Option.some(given);
    }
    for (const name of ["STRAIT_CODE_VERSION", ...HOST_COMMIT_VARIABLES]) {
      const value = yield* setVariable(name);
      if (Option.isSome(value)) {
        return value;
      }
    }
    return Option.none<string>();
  }
);

/** The canonical JSON of the definitions: the bytes the hash reads. */
export const canonicalDefinitions = Effect.fn("strait.codeVersion.canonical")(
  function* (document: DefinitionsDocument) {
    const text = yield* encodeCanonical(sortedKeys(document)).pipe(
      Effect.mapError((error) =>
        straitError(
          "strait.invalid_config",
          `The definitions could not be written as JSON: ${error.message}`
        )
      )
    );
    return new TextEncoder().encode(text);
  }
);

/** `sha256:` and the hex of the canonical JSON of the definitions. */
export const definitionsCodeVersion = Effect.fn(
  "strait.codeVersion.definitions"
)(function* (document: DefinitionsDocument) {
  const bytes = yield* canonicalDefinitions(document);
  const digest = yield* Digest.Digest;
  return `sha256:${yield* digest.digestHex(Digest.sha256, bytes)}`;
});

/** The definitions document, as an Effect that fails with the `StraitError` of a bad definition. */
export const definitionsOf = (
  input: DefinitionsInput
): Effect.Effect<DefinitionsDocument, StraitError> =>
  Effect.try({
    try: () => definitionsDocument(input),
    catch: (cause) =>
      isStraitError(cause)
        ? cause
        : straitError("strait.invalid_config", String(cause)),
  });

/**
 * The code version of the running code, by the rule of this module. A version from the option, the environment or
 * the host that the protocol refuses fails with `strait.invalid_config`.
 */
export const codeVersionFor = Effect.fn("strait.codeVersion")(function* (
  input: DefinitionsInput & { readonly codeVersion?: string | undefined }
) {
  const known = yield* knownCodeVersion(input.codeVersion);
  if (Option.isSome(known)) {
    return yield* Effect.try({
      try: () => checkCodeVersion(known.value),
      catch: (cause) =>
        isStraitError(cause)
          ? cause
          : straitError("strait.invalid_config", String(cause)),
    });
  }
  return yield* definitionsCodeVersion(yield* definitionsOf(input));
});

/** Only the string variables of an environment, such as the bindings of a Cloudflare Worker. */
const stringsOf = (
  env: Readonly<Record<string, unknown>>
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );

/**
 * The variables the code version is read from: the given ones (only their strings), else the environment of the
 * process as it is now.
 */
export const environmentOf = (
  env: Readonly<Record<string, unknown>> | undefined
): ConfigProvider.ConfigProvider =>
  env === undefined
    ? ConfigProvider.fromEnv()
    : ConfigProvider.fromEnvRecord(stringsOf(env));
