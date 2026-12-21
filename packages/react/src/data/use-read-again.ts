import type { QueryKey } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Reads a query again after a change of the run, also when the change came while a read was in flight: TanStack
 * Query joins an invalidation to a first read in flight, so a change seen during that read would be lost. The read
 * again waits until no read is in flight. Internal: the live hooks use it.
 *
 * @returns A function that marks the query as changed.
 */
export const useReadAgain = (
  queryKey: QueryKey,
  isFetching: boolean
): (() => void) => {
  const queryClient = useQueryClient();
  const changed = useRef<boolean>(false);
  const [changes, setChanges] = useState(0);
  const key = JSON.stringify(queryKey);

  useEffect(() => {
    if (changed.current && !isFetching) {
      changed.current = false;
      void queryClient.invalidateQueries({ queryKey: JSON.parse(key) });
    }
  }, [changes, isFetching, queryClient, key]);

  return useCallback(() => {
    changed.current = true;
    setChanges((count) => count + 1);
  }, []);
};
