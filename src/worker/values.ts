// biome-ignore-all lint/style/noExcessiveClassesPerFile: the WorkerValues service and the error it fails with belong together
/**
 * `WorkerValues`, the port for large values: a payload that came by reference is read, and an
 * output over the inline limit is uploaded and goes by reference. The HTTP adapter uses the run API
 * (`/v2/sdk/runs/{run_id}/values`) with the run token of the call.
 *
 * @module
 */
import { create } from "@bufbuild/protobuf";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { Digest } from "effect/crypto";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientRequest } from "effect/http";
import { pathProblem } from "../client/path-value";
import type { ValueRef } from "./_generated/worker/v1/worker_pb";
import { ValueRefSchema } from "./_generated/worker/v1/worker_pb";
import { Limits } from "./protocol";
import { toHex } from "./signature";

/**
 * A value could not be read or written. `type` is the error type of the workflow protocol that a
 * call fails with: `strait.value_unavailable`, `strait.value_too_large` or `strait.value_limit`.
 */
export class ValueError extends Schema.TaggedError<
  ValueError,
  { readonly brand: unique symbol }
>()("ValueError", {
  type: Schema.Literals([
    "strait.value_unavailable",
    "strait.value_too_large",
    "strait.value_limit",
  ]),
  message: Schema.String,
}) {}

/** The run a value belongs to, and the token that may read and write its values. */
export interface RunAccess {
  readonly runId: string;
  readonly runToken: Redacted.Redacted<string>;
}

/**
 * The port for large values.
 *
 * @example
 * ```ts
 * import { Effect } from "effect"
 * import { WorkerValues } from "@strait/ts/effect"
 *
 * const read = Effect.gen(function* () {
 *   const values = yield* WorkerValues
 *   return values
 * })
 * ```
 */
export class WorkerValues extends Context.Service<
  WorkerValues,
  {
    /** Reads a value and checks its size and hash. */
    readonly read: (
      run: RunAccess,
      ref: ValueRef
    ) => Effect.Effect<Uint8Array, ValueError>;
    /** Uploads a value and gives its reference. */
    readonly write: (
      run: RunAccess,
      bytes: Uint8Array
    ) => Effect.Effect<ValueRef, ValueError>;
  }
>()("@strait/ts/worker/values/WorkerValues") {}

const RestValueRef = Schema.Struct({
  key: Schema.String,
  size: Schema.Finite,
  sha256: Schema.String,
});

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

const unavailable = (message: string): ValueError =>
  ValueError.make({ type: "strait.value_unavailable", message });

/** The value id of a reference: the last part of its key. */
export const valueIdOf = (ref: ValueRef): string =>
  ref.uri.slice(ref.uri.lastIndexOf("/") + 1);

const failFromStatus = (
  response: HttpClientResponse.HttpClientResponse,
  what: string
): ValueError => {
  if (response.status === 413) {
    return ValueError.make({
      type: "strait.value_too_large",
      message: `Strait refused to store a value over its size limit while ${what}`,
    });
  }
  if (response.status === 409 || response.status === 429) {
    return ValueError.make({
      type: "strait.value_limit",
      message: `The run may not upload more values: at most 200 values or 500 MB per run (HTTP ${response.status}) while ${what}`,
    });
  }
  return unavailable(`HTTP ${response.status} while ${what}`);
};

const TRAILING_SLASHES = /\/+$/u;

/**
 * The HTTP adapter of {@link WorkerValues}, on the run API at `apiUrl`.
 *
 * @example
 * ```ts
 * import { FetchHttpClient } from "effect/http"
 * import { Layer } from "effect"
 * import { Digest } from "effect/crypto"
 * import { httpWorkerValues } from "@strait/ts/effect"
 *
 * const values = httpWorkerValues("https://strait.example.com").pipe(
 *   Layer.provide([FetchHttpClient.layer, Digest.layerWebCrypto]),
 * )
 * ```
 */
export const httpWorkerValues = (
  apiUrl: string
): Layer.Layer<WorkerValues, never, HttpClient.HttpClient | Digest.Digest> =>
  Layer.effect(
    WorkerValues,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const digest = yield* Digest.Digest;
      const base = apiUrl.replace(TRAILING_SLASHES, "");
      const pathPart = (field: "run_id" | "value_id", value: string) => {
        const problem = pathProblem(value);
        return problem === undefined
          ? Effect.succeed(encodeURIComponent(value))
          : Effect.fail(
              unavailable(
                `strait.invalid_input: a call of the run API needs path.${field}, which ${problem}`
              )
            );
      };
      const valuesUrl = (runId: string) =>
        Effect.map(
          pathPart("run_id", runId),
          (id) => `${base}/v2/sdk/runs/${id}/values`
        );

      const read = Effect.fn("WorkerValues.read")(function* (
        run: RunAccess,
        ref: ValueRef
      ) {
        const request = HttpClientRequest.get(
          `${yield* valuesUrl(run.runId)}/${yield* pathPart("value_id", valueIdOf(ref))}`
        ).pipe(HttpClientRequest.bearerToken(Redacted.value(run.runToken)));
        const response = yield* http
          .execute(request)
          .pipe(Effect.mapError(() => unavailable("reading a value")));
        if (response.status !== 200) {
          return yield* failFromStatus(response, "reading a value");
        }
        const bytes = new Uint8Array(
          yield* response.arrayBuffer.pipe(
            Effect.mapError(() => unavailable("reading a value"))
          )
        );
        const hash = yield* digest.digest(Digest.sha256, bytes);
        if (
          BigInt(bytes.length) !== ref.sizeBytes ||
          toHex(hash) !== toHex(ref.sha256)
        ) {
          return yield* unavailable(
            "a value did not have the size and hash of its reference"
          );
        }
        return bytes;
      });

      const write = Effect.fn("WorkerValues.write")(function* (
        run: RunAccess,
        bytes: Uint8Array
      ) {
        if (bytes.length > Limits.valueBytes) {
          return yield* ValueError.make({
            type: "strait.value_too_large",
            message: `A value of ${bytes.length} bytes is over the limit of ${Limits.valueBytes} bytes`,
          });
        }
        const sha256 = yield* digest.digestHex(Digest.sha256, bytes);
        const request = HttpClientRequest.post(
          yield* valuesUrl(run.runId)
        ).pipe(
          HttpClientRequest.bearerToken(Redacted.value(run.runToken)),
          HttpClientRequest.setHeader("Strait-Value-Sha256", sha256),
          HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream")
        );
        const response = yield* http
          .execute(request)
          .pipe(Effect.mapError(() => unavailable("uploading a value")));
        if (response.status !== 201 && response.status !== 200) {
          return yield* failFromStatus(response, "uploading a value");
        }
        const body = yield* response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(RestValueRef)),
          Effect.mapError(() =>
            unavailable("the answer to an upload was not a value reference")
          )
        );
        return create(ValueRefSchema, {
          uri: body.key,
          sizeBytes: BigInt(body.size),
          sha256: fromHex(body.sha256),
        });
      });

      return WorkerValues.of({ read, write });
    })
  );
