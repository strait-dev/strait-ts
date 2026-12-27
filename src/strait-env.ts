/**
 * The variables the client, the worker and `serve()` read, by one rule: a blank variable counts as one that is not
 * set, and the API is `STRAIT_API_URL`, then its older name `STRAIT_BASE_URL`. There is no default: the API key and the
 * run tokens go to that address, so it is never a guess.
 *
 * @module
 */
import { Config, Effect, Option } from "effect";

/** How to give the URL of the API, for an error that misses it. */
export const API_URL_HINT =
  "set STRAIT_API_URL to the URL of your Strait server, such as http://localhost:8080 for a local one";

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

/** The URL of the REST API that the environment gives, or none. */
export const apiUrlFromEnv = Effect.gen(function* () {
  const apiUrl = yield* envString("STRAIT_API_URL");
  const baseUrl = yield* envString("STRAIT_BASE_URL");
  return Option.orElse(apiUrl, () => baseUrl);
});
