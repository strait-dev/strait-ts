import type { FetchLike } from "../../runtime";

/**
 * Creates a fetch wrapper that deduplicates concurrent identical GET requests.
 *
 * When multiple callers issue the same GET request (identical URL) at the
 * same time, only one HTTP call is made and the response is shared. POST,
 * PUT, PATCH, DELETE requests are never deduplicated.
 *
 * The dedup key is computed from the full URL (including query params).
 * Once the underlying fetch resolves or rejects, the key is removed so
 * subsequent calls issue a fresh request.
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

    const key = String(input);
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
