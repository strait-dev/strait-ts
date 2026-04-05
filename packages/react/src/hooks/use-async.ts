import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Internal SWR-style hook for async data fetching with caching.
 */
export type UseAsyncResult<T> = {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly isLoading: boolean;
  readonly mutate: () => void;
};

export const useAsync = <T>(
  fetcher: () => Promise<T>,
  deps: readonly unknown[],
): UseAsyncResult<T> => {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(undefined);
  const [isLoading, setIsLoading] = useState(true);
  const versionRef = useRef(0);

  const execute = useCallback(() => {
    const version = ++versionRef.current;
    setIsLoading(true);
    setError(undefined);

    fetcher()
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
