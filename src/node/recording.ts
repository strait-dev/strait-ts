import { writeFile } from "node:fs/promises";

import type { FetchLike } from "../client/promise";

const SDK_VERSION = "0.1.2";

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
   * When `true`, validates that each incoming request matches the recorded
   * request's method and URL. Throws on mismatch.
   *
   * @default false
   */
  readonly strict?: boolean | undefined;
};

/**
 * Creates a fetch wrapper that records all HTTP interactions.
 *
 * The returned `fetch` function behaves identically to the underlying
 * implementation, but captures each request/response pair into an
 * in-memory recording. Call `getRecording()` to retrieve the captured
 * interactions, or `saveToFile(path)` to persist them as JSON.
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
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_...", fetch });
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

  const fetch: FetchLike = async (input, init) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    const requestHeaders = init?.headers
      ? Object.fromEntries(new Headers(init.headers as HeadersInit).entries())
      : {};
    let requestBody: unknown;

    if (init?.body) {
      try {
        requestBody = JSON.parse(init.body as string);
      } catch {
        requestBody = init.body;
      }
    }

    const start = Date.now();
    const response = await baseFetch(input, init);
    const durationMs = Date.now() - start;

    const responseHeaders = Object.fromEntries(response.headers.entries());
    const cloned = response.clone();
    const responseText = await cloned.text();
    let responseBody: unknown;
    try {
      responseBody = JSON.parse(responseText);
    } catch {
      responseBody = responseText || undefined;
    }

    interactions.push({
      request: { method, url, headers: requestHeaders, body: requestBody },
      response: {
        status: response.status,
        headers: responseHeaders,
        body: responseBody,
      },
      durationMs,
    });

    return response;
  };

  const getRecording = (): Recording => ({
    interactions: [...interactions],
    metadata: {
      capturedAt: new Date().toISOString(),
      sdkVersion: SDK_VERSION,
    },
  });

  const saveToFile = async (path: string): Promise<void> => {
    const recording = getRecording();
    await writeFile(path, JSON.stringify(recording, null, 2), "utf-8");
  };

  return { fetch, getRecording, saveToFile };
};

/**
 * Creates a fetch implementation that replays recorded HTTP interactions.
 *
 * By default, interactions are matched in order (index-based). Enable
 * `strict` mode to validate that each incoming request matches the
 * recorded method and URL.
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
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_...", fetch: replayFetch });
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
    if (index >= recording.interactions.length) {
      return Promise.reject(
        new Error(
          `Replay exhausted: ${recording.interactions.length} interactions recorded, request #${index + 1} attempted`
        )
      );
    }

    const interaction = recording.interactions[index];
    if (!interaction) {
      return Promise.reject(new Error(`Replay has no interaction #${index}`));
    }

    if (options?.strict) {
      const method = (init?.method ?? "GET").toUpperCase();
      const url = String(input);
      if (
        interaction.request.method !== method ||
        interaction.request.url !== url
      ) {
        return Promise.reject(
          new Error(
            `Replay mismatch at #${index}: expected ${interaction.request.method} ${interaction.request.url}, got ${method} ${url}`
          )
        );
      }
    }

    index += 1;

    const body =
      interaction.response.body === undefined
        ? undefined
        : JSON.stringify(interaction.response.body);

    return Promise.resolve(
      new Response(body, {
        status: interaction.response.status,
        headers: interaction.response.headers as Record<string, string>,
      })
    );
  };
};
