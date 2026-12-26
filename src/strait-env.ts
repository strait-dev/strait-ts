/**
 * The variables the client, the worker and `serve()` read, by one rule: a blank variable counts as one that is not
 * set, and the API is `STRAIT_API_URL`, then its older name `STRAIT_BASE_URL`, then `https://api.strait.dev`.
 *
 * @module
 */
import { Config, Effect, Option } from "effect";

const DEFAULT_API_URL = "https://api.strait.dev";

/** The variable `name`, when it is set and not blank. */
export const envString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value) => value.trim() !== ""))
  );

/**
 * Whether `STRAIT_ALLOW_HTTP` is `true` or `1`: plain `http://` is then allowed for a host that is not local. A variable
 * that cannot be read is a no, so the options still work without an environment.
 */
export const allowHttpFromEnv = envString("STRAIT_ALLOW_HTTP").pipe(
  Config.map(
    Option.exists((value) => ["true", "1"].includes(value.trim().toLowerCase()))
  ),
  Effect.orElseSucceed(() => false)
);

/** The URL of the REST API that the environment gives, else the hosted one. */
export const apiUrlFromEnv = Effect.gen(function* () {
  const apiUrl = yield* envString("STRAIT_API_URL");
  const baseUrl = yield* envString("STRAIT_BASE_URL");
  return Option.getOrElse(
    Option.orElse(apiUrl, () => baseUrl),
    () => DEFAULT_API_URL
  );
});
