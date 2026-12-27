/**
 * The HTTP recorder of `@strait/ts/node`: a `fetch` that records each request and its answer, and a `fetch` that
 * plays a recording back in order, for tests of code that calls the REST API without a server. A workflow or a job
 * under test runs on `@strait/ts/testing` instead, which needs no recording.
 *
 * @module
 */
import {
  Cause,
  Clock,
  Data,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Schema,
} from "effect";
import { version as SDK_VERSION } from "../../package.json";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { FetchLike } from "../client/promise";
import { NodeFileLayer } from "./node-fs";

/**
 * A single recorded HTTP request/response pair.
 *
 * @example
 * ```ts
 * import { createRecordingFetch, type RecordedInteraction } from "@strait/ts/node";
 *
 * const recorder = createRecordingFetch(globalThis.fetch);
 * const slow: readonly RecordedInteraction[] = recorder.getRecording().interactions.filter((i) => i.durationMs > 1000);
 * ```
 */
export type RecordedInteraction = {
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown | undefined;
  };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown | undefined;
  };
  readonly durationMs: number;
};

/**
 * A full recording containing one or more HTTP interactions.
 *
 * @example
 * ```ts
 * import { readFile } from "node:fs/promises";
 * import { createReplayFetch, type Recording } from "@strait/ts/node";
 *
 * const recording = JSON.parse(await readFile("fixtures/runs.json", "utf8")) as Recording;
 * const fetch = createReplayFetch(recording);
 * ```
 */
export type Recording = {
  readonly interactions: readonly RecordedInteraction[];
  readonly metadata: {
    readonly capturedAt: string;
    readonly sdkVersion: string;
  };
};

/**
 * Options for {@link createReplayFetch}.
 *
 * @example
 * ```ts
 * import { createReplayFetch, type CreateReplayOptions } from "@strait/ts/node";
 *
 * const options: CreateReplayOptions = { strict: true };
 * const fetch = createReplayFetch(recording, options);
 * ```
 */
export type CreateReplayOptions = {
  /**
   * When `true`, each request must have the method and URL of the recorded request at its place, or the replay
   * rejects it with a `StraitError` of code `strait.replay_mismatch`.
   *
   * @default false
   */
  readonly strict?: boolean | undefined;
};

/** The base fetch rejected, or its body could not be read: the recorder passes the cause on unchanged. */
class FetchFailed extends Data.TaggedError("FetchFailed")<{
  readonly cause: unknown;
}> {}

const decodeText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const encodeRecording = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown, { space: 2 })
);
const encodeBody = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

/** A body as the JSON it holds, else its text; an empty body is none. */
const bodyOf = (text: string): Effect.Effect<unknown> =>
  text === ""
    ? Effect.succeed(undefined)
    : decodeText(text).pipe(Effect.orElseSucceed(() => text));

const HIDDEN = "[secret]";
const SECRET_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "set-cookie",
  "x-api-key",
  "x-run-token",
];
const SECRET_FIELDS: ReadonlySet<string> = new Set([
  "endpoint_signing_secret",
  "signing_secret",
]);

/** The headers without the values that let somebody call Strait: a recording is a file that people commit. */
const safeHeaders = (given: ConstructorParameters<typeof Headers>[0]) => {
  const headers = new Headers(given);
  for (const name of SECRET_HEADERS) {
    if (headers.has(name)) {
      headers.set(name, HIDDEN);
    }
  }
  return Object.fromEntries(headers.entries());
};

/** A JSON body without the signing secrets in it. */
const safeBody = (body: unknown): unknown => {
  if (Array.isArray(body)) {
    return body.map(safeBody);
  }
  return typeof body === "object" &&
    body !== null &&
    Object.getPrototypeOf(body) === Object.prototype
    ? Object.fromEntries(
        Object.entries(body).map(([name, value]) => [
          name,
          SECRET_FIELDS.has(name) && value !== null ? HIDDEN : safeBody(value),
        ])
      )
    : body;
};

/** The text of a body that `fetch` was given as text or as bytes. */
const textOf = (body: unknown): string | undefined => {
  if (typeof body === "string") {
    return body;
  }
  return body instanceof Uint8Array || body instanceof ArrayBuffer
    ? new TextDecoder().decode(body)
    : undefined;
};

/** Runs an Effect of the recorder: its value, or a rejection with the cause of its failure. */
const run = <A>(
  effect: Effect.Effect<A, FetchFailed | StraitError>
): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) => {
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }
    const error = Cause.squash(exit.cause);
    return Promise.reject(error instanceof FetchFailed ? error.cause : error);
  });

const record = Effect.fnUntraced(function* (
  baseFetch: FetchLike,
  interactions: RecordedInteraction[],
  input: Parameters<FetchLike>[0],
  init: Parameters<FetchLike>[1]
) {
  const requestBody = init?.body;
  const requestText = textOf(requestBody);
  const body =
    requestText === undefined ? requestBody : yield* bodyOf(requestText);
  const start = yield* Clock.currentTimeMillis;
  const response = yield* Effect.tryPromise({
    try: () => baseFetch(input, init),
    catch: (cause) => new FetchFailed({ cause }),
  });
  const durationMs = (yield* Clock.currentTimeMillis) - start;
  const text = yield* Effect.tryPromise({
    try: () => response.clone().text(),
    catch: (cause) => new FetchFailed({ cause }),
  });
  interactions.push({
    request: {
      method: init?.method ?? "GET",
      url: String(input),
      headers: safeHeaders(init?.headers),
      body: safeBody(body),
    },
    response: {
      status: response.status,
      headers: safeHeaders(response.headers),
      body: safeBody(yield* bodyOf(text)),
    },
    durationMs,
  });
  return response;
});

const recordingOf = (
  interactions: readonly RecordedInteraction[]
): Effect.Effect<Recording> =>
  DateTime.now.pipe(
    Effect.map((now) => ({
      interactions: [...interactions],
      metadata: {
        capturedAt: DateTime.formatIso(now),
        sdkVersion: SDK_VERSION,
      },
    }))
  );

const save = Effect.fnUntraced(function* (
  interactions: readonly RecordedInteraction[],
  path: string
) {
  const recording = yield* recordingOf(interactions);
  const text = yield* encodeRecording(recording).pipe(
    Effect.mapError(() =>
      straitError(
        "strait.invalid_input",
        "A recorded body is not JSON and the recording cannot be saved. Record requests whose bodies are text or JSON",
        { field: "path" }
      )
    )
  );
  const fs = yield* FileSystem.FileSystem;
  yield* fs
    .writeFile(path, new TextEncoder().encode(text))
    .pipe(
      Effect.mapError((error) =>
        straitError(
          "strait.invalid_input",
          `The recording could not be written to ${path} (${error.message}). Pass a path in a folder that exists and may be written`,
          { field: "path" }
        )
      )
    );
});

/**
 * Creates a fetch wrapper that records all HTTP interactions.
 *
 * The returned `fetch` function behaves identically to the underlying
 * implementation, but captures each request/response pair into an
 * in-memory recording. Call `getRecording()` to retrieve the captured
 * interactions, or `saveToFile(path)` to persist them as JSON. A failed
 * write rejects with a `StraitError` of code `strait.invalid_input`.
 *
 * The API key, cookies, run tokens and signing secrets are recorded as `[secret]`. All other data of an answer is
 * recorded as it came, so read the file before you commit it.
 *
 * @param baseFetch - The underlying fetch implementation to wrap.
 * @returns An object with the recording fetch, accessor, and file saver.
 *
 * @example
 * ```ts
 * import { createClient } from "@strait/ts";
 * import { createRecordingFetch } from "@strait/ts/node";
 *
 * const { fetch, saveToFile } = createRecordingFetch(globalThis.fetch);
 * const client = createClient({ apiUrl: "https://strait.example.com", apiKey: "strait_...", fetch });
 *
 * await client.jobs.list();
 * await saveToFile("fixtures/list-jobs.json");
 * ```
 */
export const createRecordingFetch = (
  baseFetch: FetchLike
): {
  readonly fetch: FetchLike;
  readonly getRecording: () => Recording;
  readonly saveToFile: (path: string) => Promise<void>;
} => {
  const interactions: RecordedInteraction[] = [];
  return {
    fetch: (input, init) => run(record(baseFetch, interactions, input, init)),
    getRecording: () => Effect.runSync(recordingOf(interactions)),
    saveToFile: (path) =>
      run(
        // saveToFile is an entry point of the Promise API: it provides the file system once.
        // @effect-diagnostics-next-line strictEffectProvide:off
        save(interactions, path).pipe(Effect.provide(NodeFileLayer))
      ),
  };
};

/** The recorded answer at `index` for a request, or the `StraitError` that says why there is none. */
const replayAt = (
  recording: Recording,
  index: number,
  request: { readonly method: string; readonly url: string },
  strict: boolean
): Effect.Effect<RecordedInteraction, StraitError> => {
  const interaction = recording.interactions[index];
  if (interaction === undefined) {
    return Effect.fail(
      straitError(
        "strait.replay_exhausted",
        `The recording has ${recording.interactions.length} interactions, and request ${index + 1} (${request.method} ${request.url}) has none`
      )
    );
  }
  if (
    strict &&
    (interaction.request.method !== request.method ||
      interaction.request.url !== request.url)
  ) {
    return Effect.fail(
      straitError(
        "strait.replay_mismatch",
        `Request ${index + 1} is ${request.method} ${request.url}, but the recording has ${interaction.request.method} ${interaction.request.url} at that place`
      )
    );
  }
  return Effect.succeed(interaction);
};

const responseOf = Effect.fnUntraced(function* (
  interaction: RecordedInteraction
) {
  const { body } = interaction.response;
  const text =
    body === undefined
      ? undefined
      : yield* encodeBody(body).pipe(
          Effect.mapError(() =>
            straitError(
              "strait.replay_mismatch",
              "A recorded response body is not JSON. Record the response again with createRecordingFetch"
            )
          )
        );
  return new Response(text, {
    status: interaction.response.status,
    headers: interaction.response.headers,
  });
});

/**
 * Creates a fetch implementation that replays recorded HTTP interactions.
 *
 * Interactions are matched in order (index-based). A request past the end of
 * the recording rejects with a `StraitError` of code `strait.replay_exhausted`.
 * Enable `strict` mode to validate that each incoming request matches the
 * recorded method and URL (`strait.replay_mismatch` when it does not).
 *
 * @param recording - A previously captured {@link Recording}.
 * @param options - Replay configuration.
 * @returns A fetch function that replays recorded responses.
 *
 * @example
 * ```ts
 * import { readFile } from "node:fs/promises";
 * import { createClient } from "@strait/ts";
 * import { createReplayFetch, type Recording } from "@strait/ts/node";
 *
 * const recording = JSON.parse(await readFile("fixtures/list-jobs.json", "utf8")) as Recording;
 * const replayFetch = createReplayFetch(recording, { strict: true });
 * const client = createClient({ apiUrl: "https://strait.example.com", apiKey: "strait_...", fetch: replayFetch });
 *
 * const jobs = await client.jobs.list();
 * ```
 */
export const createReplayFetch = (
  recording: Recording,
  options?: CreateReplayOptions
): FetchLike => {
  let index = 0;
  return (input, init) => {
    const request = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: String(input),
    };
    return run(
      replayAt(recording, index, request, options?.strict === true).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            index += 1;
          })
        ),
        Effect.flatMap(responseOf)
      )
    );
  };
};
