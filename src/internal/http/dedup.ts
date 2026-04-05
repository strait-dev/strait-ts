import type { FetchLike } from "../../runtime";

/**
 * Extracts a string key from a fetch input for dedup purposes.
 *
 * Handles `string`, `URL`, and `Request` object inputs.
 */
const extractUrl = (input: RequestInfo | URL): string => {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  if (input instanceof Request) {
    return input.url;
  }
  return String(input);
};

/**
 * Creates a fetch wrapper that deduplicates concurrent identical GET requests.
 *
 * When multiple callers issue the same GET request (identical URL including
 * query params) at the same time, only one HTTP call is made and the
 * response is cloned for each caller.
 *
 * POST, PUT, PATCH, DELETE requests are never deduplicated.
 *
 * Note: Dedup keys are based on the full URL only. Request headers
 * (including Authorization) are not factored into the key. This is safe
 * for same-client dedup since all requests from one client share the
 * same auth configuration.
 *
 * @param baseFetch - The underlying fetch implementation to wrap.
 * @returns A dedup-aware fetch function.
 *
 * @example
 * ```ts
 * const dedupFetch = createDedupFetch(globalThis.fetch);
 * // These two concurrent GETs produce only one HTTP call:
 * const [a, b] = await Promise.all([
 *   dedupFetch("https://api.example.com/data"),
 *   dedupFetch("https://api.example.com/data"),
 * ]);
 * ```
 */
export const createDedupFetch = (baseFetch: FetchLike): FetchLike => {
  const inflight = new Map<string, Promise<Response>>();

  return (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();

    if (method !== "GET") {
      return baseFetch(input, init);
    }

    const key = extractUrl(input);
    const existing = inflight.get(key);
    if (existing) {
      return existing.then((r) => r.clone());
    }

    const promise = baseFetch(input, init).then(
      (response) => {
        inflight.delete(key);
        return response;
      },
      (error) => {
        inflight.delete(key);
        throw error;
      },
    );

    inflight.set(key, promise);
    return promise.then((r) => r.clone());
  };
};
