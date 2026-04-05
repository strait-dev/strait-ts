import { writeFile } from "node:fs/promises";

import type { FetchLike } from "../runtime";

/**
 * A single recorded HTTP request/response pair.
 */
export type RecordedInteraction = {
  readonly request: {
    readonly method: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown;
  };
  readonly response: {
    readonly status: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown;
  };
  readonly durationMs: number;
};

/**
 * A full recording containing one or more HTTP interactions.
 */
export type Recording = {
  readonly interactions: readonly RecordedInteraction[];
  readonly metadata: {
    readonly capturedAt: string;
    readonly sdkVersion: string;
  };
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
 * import { createRecordingFetch } from "@strait/ts/testing";
 *
 * const { fetch, saveToFile } = createRecordingFetch(globalThis.fetch);
 * const client = createClient(config, { fetch });
 *
 * await client.listJobs({ query: { project_id: "proj_1" } });
 * await saveToFile("fixtures/list-jobs.json");
 * ```
 */
export const createRecordingFetch = (
  baseFetch: FetchLike,
): {
  readonly fetch: FetchLike;
  readonly getRecording: () => Recording;
  readonly saveToFile: (path: string) => Promise<void>;
} => {
  const interactions: RecordedInteraction[] = [];

  const fetch: FetchLike = async (input, init) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    const requestHeaders = (init?.headers ?? {}) as Record<string, string>;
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
      request: {
        method,
        url,
        headers: requestHeaders,
        body: requestBody,
      },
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
      sdkVersion: "0.1.2",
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
 * Interactions are matched in order: the first call returns the first
 * recorded response, the second call returns the second, etc.
 * Throws when more requests are made than were recorded.
 *
 * @param recording - A previously captured {@link Recording}.
 * @returns A fetch function that replays recorded responses.
 *
 * @example
 * ```ts
 * import { createReplayFetch } from "@strait/ts/testing";
 * import recording from "./fixtures/list-jobs.json";
 *
 * const replayFetch = createReplayFetch(recording);
 * const client = createClient(config, { fetch: replayFetch });
 *
 * // This call returns the recorded response without making a real HTTP request
 * const jobs = await client.listJobs({ query: { project_id: "proj_1" } });
 * ```
 */
export const createReplayFetch = (recording: Recording): FetchLike => {
  let index = 0;

  return () => {
    if (index >= recording.interactions.length) {
      return Promise.reject(
        new Error(
          `Replay exhausted: ${recording.interactions.length} interactions recorded, request #${index + 1} attempted`,
        ),
      );
    }

    const interaction = recording.interactions[index];
    index++;

    const body =
      interaction.response.body === undefined
        ? undefined
        : JSON.stringify(interaction.response.body);

    return Promise.resolve(
      new Response(body, {
        status: interaction.response.status,
        headers: interaction.response.headers as Record<string, string>,
      }),
    );
  };
};
