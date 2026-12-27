/**
 * The run API as an Effect service: `RunApi` and `httpRunApiLayer`. Only `@strait/ts/effect` reaches this module, so
 * a bundle of the Promise entry carries neither.
 *
 * @module
 */
import { Context, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import type { HttpClient } from "effect/http";
import type { StraitError } from "../client/errors";
import type { HttpRunApiOptions, RunApiShape } from "./run-api";
import { makeHttpRunApi } from "./run-api";

/**
 * The run API of the current run, as an Effect service.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { RunApi } from "@strait/ts/effect";
 *
 * const beat = Effect.gen(function* () {
 *   const api = yield* RunApi;
 *   yield* api.heartbeat;
 * });
 * ```
 */
export class RunApi extends Context.Service<RunApi, RunApiShape>()(
  "@strait/ts/job/run-api/RunApi"
) {}

/**
 * A layer of the HTTP run API of one attempt.
 *
 * @example
 * ```ts
 * import { FetchHttpClient } from "effect/http";
 * import { Layer } from "effect";
 * import { httpRunApiLayer } from "@strait/ts/effect";
 *
 * const baseUrl = "https://strait.example.com";
 * const live = httpRunApiLayer({ apiUrl: baseUrl, runToken, runId }).pipe(Layer.provide(FetchHttpClient.layer));
 * ```
 */
export const httpRunApiLayer = (
  options: HttpRunApiOptions
): Layer.Layer<RunApi, StraitError, HttpClient.HttpClient> =>
  Layer.effect(RunApi, makeHttpRunApi(options)).pipe(
    Layer.provide(SecureRandom.layerWebCrypto)
  );
