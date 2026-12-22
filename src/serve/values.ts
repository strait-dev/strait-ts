/**
 * Large values of a job call: a payload that Strait sent as a reference, and an output too large to answer
 * inline. Both go through the run API with the run token: `GET /v2/sdk/runs/{run_id}/values/{value_id}` and
 * `POST /v2/sdk/runs/{run_id}/values`.
 *
 * @module
 */
import { Effect, Schema } from "effect";
import { Digest } from "effect/crypto";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { pathProblem } from "../client/path-value";
import { Limit, ValueRef } from "./protocol";

/** A large value could not be read or stored. `code` is stable; `message` says what to check. */
export class ValueError extends Schema.TaggedError<
  ValueError,
  { readonly brand: unique symbol }
>()("ValueError", {
  code: Schema.Literals(["strait.value_unavailable", "strait.value_too_large"]),
  message: Schema.String,
}) {}

const sha256Hex = Effect.fn("strait.serve.sha256Hex")(function* (
  bytes: Uint8Array
) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, bytes);
});

const unavailable = (message: string) =>
  new ValueError({ code: "strait.value_unavailable", message });

/** Where and as whom the run API is called. */
export type RunApi = {
  readonly apiUrl: string;
  readonly runId: string;
  readonly runToken: string | undefined;
};

const TRAILING_SLASHES = /\/+$/u;

const pathPart = (field: "run_id" | "value_id", value: string) => {
  const problem = pathProblem(value);
  return problem === undefined
    ? Effect.succeed(encodeURIComponent(value))
    : Effect.fail(
        unavailable(
          `strait.invalid_input: a call of the run API needs path.${field}, which ${problem}.`
        )
      );
};

/** The URL of the values of the run. */
const valuesUrl = (api: RunApi) =>
  Effect.map(
    pathPart("run_id", api.runId),
    (runId) =>
      `${api.apiUrl.replace(TRAILING_SLASHES, "")}/v2/sdk/runs/${runId}/values`
  );

const tokenOf = (api: RunApi) =>
  api.runToken === undefined || api.runToken === ""
    ? Effect.fail(
        unavailable(
          "The call has no X-Run-Token, so the large value cannot be read or stored. Only Strait's calls carry one."
        )
      )
    : Effect.succeed(api.runToken);

/** Reads the value `ref` points to and checks its size and hash. */
export const readValue = Effect.fn("strait.serve.readValue")(
  function* (api: RunApi, ref: ValueRef) {
    const token = yield* tokenOf(api);
    const valueId = ref.key.split("/").at(-1) ?? "";
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatusOk
    );
    const response = yield* client.execute(
      HttpClientRequest.get(
        `${yield* valuesUrl(api)}/${yield* pathPart("value_id", valueId)}`
      ).pipe(HttpClientRequest.bearerToken(token))
    );
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    if (bytes.length !== ref.size || (yield* sha256Hex(bytes)) !== ref.sha256) {
      return yield* unavailable(
        "The large value read from Strait does not have the size and SHA-256 of its reference. The call is retried."
      );
    }
    return bytes;
  },
  Effect.catchTags({
    HttpClientError: (error) =>
      Effect.fail(
        unavailable(
          `Reading a large value from Strait failed: ${error.message}. The call is retried.`
        )
      ),
  })
);

/** Stores `bytes` as a value of the run and returns its reference. */
export const uploadValue = Effect.fn("strait.serve.uploadValue")(
  function* (api: RunApi, bytes: Uint8Array) {
    if (bytes.length > Limit.valueBytes) {
      return yield* new ValueError({
        code: "strait.value_too_large",
        message: `The output is ${bytes.length} bytes; Strait takes at most ${Limit.valueBytes} (10 MiB). Return less, or store the data yourself and return where it is.`,
      });
    }
    const token = yield* tokenOf(api);
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatusOk
    );
    const response = yield* client.execute(
      HttpClientRequest.post(yield* valuesUrl(api)).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.setHeader(
          "strait-value-sha256",
          yield* sha256Hex(bytes)
        ),
        HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream")
      )
    );
    return yield* HttpClientResponse.schemaBodyJson(ValueRef)(response);
  },
  Effect.catchTags({
    HttpClientError: (error) =>
      Effect.fail(
        unavailable(
          `Storing a large output in Strait failed: ${error.message}. The call is retried.`
        )
      ),
    SchemaError: () =>
      Effect.fail(
        unavailable(
          "Strait answered the upload of a large output with something that is not a value reference."
        )
      ),
  })
);
