/**
 * The client as an Effect service: `StraitClient` and `clientLayer`. Only `@strait/ts/effect` reaches this module,
 * so a bundle of the Promise entry carries neither.
 *
 * @module
 */
import { Context, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import type { HttpClient } from "effect/http";
import type { EffectClient } from "./client";
import { makeClient } from "./client";
import type { StraitError } from "./errors";
import type { ClientOptions } from "./types";

/**
 * The client of the Strait REST API as an Effect service.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { FetchHttpClient } from "effect/http";
 * import { clientLayer, StraitClient } from "@strait/ts/effect";
 *
 * const program = Effect.gen(function* () {
 *   const client = yield* StraitClient;
 *   return yield* client.runs.list();
 * }).pipe(
 *   Effect.provide(clientLayer({ apiUrl: "https://strait.example.com", apiKey: "strait_..." })),
 *   Effect.provide(FetchHttpClient.layer),
 * );
 * ```
 */
export class StraitClient extends Context.Service<StraitClient, EffectClient>()(
  "@strait/ts/client/client/StraitClient"
) {}

/**
 * A layer that checks the options and builds the {@link StraitClient} on the `HttpClient` of the context. What the
 * options leave out comes from `STRAIT_API_KEY` and `STRAIT_API_URL`.
 *
 * @example
 * ```ts
 * import { FetchHttpClient } from "effect/http";
 * import { Layer } from "effect";
 * import { clientLayer } from "@strait/ts/effect";
 *
 * const live = clientLayer().pipe(
 *   Layer.provide(FetchHttpClient.layer),
 * );
 * ```
 */
export const clientLayer = (
  options: ClientOptions = {}
): Layer.Layer<StraitClient, StraitError, HttpClient.HttpClient> =>
  Layer.effect(StraitClient, makeClient(options)).pipe(
    Layer.provide(SecureRandom.layerWebCrypto)
  );
