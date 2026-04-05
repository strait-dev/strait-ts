import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Result from {@link useAsync}.
 */
export type UseAsyncResult<T> = {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly isLoading: boolean;
  readonly mutate: () => void;
};

/**
 * Internal hook for async data fetching with stale-request cancellation.
 *
 * Uses a version counter to discard results from outdated fetcher calls.
 * The `fetcher` is tracked via a ref to avoid stale closure issues.
 *
 * Note: The underlying Promise is not aborted on cleanup -- only its
 * state updates are discarded. For true cancellation, the fetcher
 * should accept an AbortSignal.
 */
export const useAsync = <T>(
  fetcher: () => Promise<T>,
  deps: readonly unknown[],
): UseAsyncResult<T> => {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const versionRef = useRef(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const execute = useCallback(() => {
    const version = ++versionRef.current;
    setIsLoading(true);
    setError(undefined);

    fetcherRef.current()
      .then((result) => {
        if (versionRef.current === version) {
          setData(result);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        if (versionRef.current === version) {
          setError(err);
          setIsLoading(false);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    execute();
  }, [execute]);

  return { data, error, isLoading, mutate: execute };
};
