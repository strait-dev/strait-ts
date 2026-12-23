/**
 * The HTTP adapters of {@link RunLink} and {@link ValueStore}, as `serve()` uses them: the routes under
 * `/v2/sdk/runs/{run_id}` of the Strait API, with the run token of the call. A save is sent as the bytes it was given,
 * so a send again is the same bytes. The token is never logged.
 *
 * @module
 */
import type { Redacted } from "effect";
import { Context, Effect, Schema } from "effect";
import { Digest } from "effect/crypto";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientRequest } from "effect/http";
import { pathProblem } from "../../client/path-value";
import { LinkError } from "../ports/link-error";
import type { StepsQuery } from "../ports/run-link";
import { RunLink } from "../ports/run-link";
import { ValueStore } from "../ports/value-store";
import { PROTOCOL_VERSION } from "../protocol/limits";
import { StepsPage, ValueRef } from "../protocol/wire";

/** Where a call reaches Strait: the API, the run and the token of the call. @internal */
export interface RunAccess {
  readonly api: string;
  readonly runId: string;
  readonly token: Redacted.Redacted<string>;
}

const TRAILING_SLASHES = /\/+$/u;
const decodePage = Schema.decodeUnknownEffect(StepsPage);
const decodeRef = Schema.decodeUnknownEffect(ValueRef);

const linkError = (message: string, status?: number): LinkError =>
  new LinkError({
    message,
    ...(status === undefined ? {} : { status }),
  });

/** The URL of a route of the run, or of one value of it. */
const runUrl = (
  access: RunAccess,
  route: "steps" | "values",
  valueId?: string
): Effect.Effect<string, LinkError> => {
  for (const [field, value] of [
    ["run_id", access.runId],
    ["value_id", valueId],
  ] as const) {
    const problem = value === undefined ? undefined : pathProblem(value);
    if (problem !== undefined) {
      return Effect.fail(
        linkError(
          `strait.invalid_input: a call of the run API needs path.${field}, which ${problem}`
        )
      );
    }
  }
  const url = `${access.api.replace(TRAILING_SLASHES, "")}/v2/sdk/runs/${encodeURIComponent(access.runId)}/${route}`;
  return Effect.succeed(
    valueId === undefined ? url : `${url}/${encodeURIComponent(valueId)}`
  );
};

/** The query of a page of the journal. */
const queryOf = (query: StepsQuery): string => {
  const params = new URLSearchParams();
  if (query.after !== undefined) {
    params.set("after", query.after);
  }
  if (query.of !== undefined) {
    params.set("of", query.of);
  }
  if (query.seen !== undefined) {
    params.set("seen", String(query.seen));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
};

/**
 * The run link and the value store of one call over HTTP, as services to provide to the call.
 *
 * @internal
 */
export const httpRunLink = (
  access: RunAccess
): Effect.Effect<
  Context.Context<RunLink | ValueStore>,
  never,
  HttpClient.HttpClient | Digest.Digest
> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const digest = yield* Digest.Digest;
    const send = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(
          request.pipe(
            HttpClientRequest.bearerToken(access.token),
            HttpClientRequest.setHeader("Strait-Protocol", PROTOCOL_VERSION)
          )
        )
        .pipe(
          Effect.mapError((error) =>
            linkError(`Strait could not be reached: ${error.message}`)
          )
        );
    const failed = (
      response: HttpClientResponse.HttpClientResponse,
      what: string
    ) =>
      linkError(
        `Strait answered HTTP ${response.status} to ${what}`,
        response.status
      );

    const link = RunLink.of({
      save: Effect.fn("strait.workflow.http.save")(function* (body: string) {
        const response = yield* send(
          HttpClientRequest.post(yield* runUrl(access, "steps")).pipe(
            HttpClientRequest.bodyText(body, "application/json")
          )
        );
        const answer = yield* response.text.pipe(
          Effect.mapError(() => linkError("the answer to a save was lost"))
        );
        return { status: response.status, body: answer };
      }),
      steps: Effect.fn("strait.workflow.http.steps")(function* (
        query: StepsQuery
      ) {
        const response = yield* send(
          HttpClientRequest.get(
            `${yield* runUrl(access, "steps")}${queryOf(query)}`
          )
        );
        if (response.status !== 200) {
          return yield* failed(response, "a read of the journal");
        }
        return yield* response.json.pipe(
          Effect.flatMap(decodePage),
          Effect.mapError(() =>
            linkError("a page of the journal is not a page of the protocol")
          )
        );
      }),
    });

    const store = ValueStore.of({
      upload: Effect.fn("strait.workflow.http.upload")(function* (
        value: Uint8Array
      ) {
        const sha256 = yield* digest.digestHex(Digest.sha256, value);
        const response = yield* send(
          HttpClientRequest.post(yield* runUrl(access, "values")).pipe(
            HttpClientRequest.setHeader("Strait-Value-Sha256", sha256),
            HttpClientRequest.bodyUint8Array(value, "application/octet-stream")
          )
        );
        if (response.status !== 201 && response.status !== 200) {
          return yield* failed(response, "an upload");
        }
        return yield* response.json.pipe(
          Effect.flatMap(decodeRef),
          Effect.mapError(() =>
            linkError("the answer to an upload is not a value reference")
          )
        );
      }),
      download: Effect.fn("strait.workflow.http.download")(function* (
        ref: ValueRef
      ) {
        const id = ref.key.slice(ref.key.lastIndexOf("/") + 1);
        const response = yield* send(
          HttpClientRequest.get(yield* runUrl(access, "values", id))
        );
        if (response.status !== 200) {
          return yield* failed(response, "a read of a value");
        }
        const bytes = yield* response.arrayBuffer.pipe(
          Effect.mapError(() => linkError("a value could not be read"))
        );
        return new Uint8Array(bytes);
      }),
    });

    return Context.make(RunLink, link).pipe(Context.add(ValueStore, store));
  });
