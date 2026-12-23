import type { Duration, StraitError } from "@strait/ts";
import { useQuery } from "@tanstack/react-query";

// Built into this package, so an option reads as one of the client.
import { LONGEST_TIMER_MS, readDuration } from "../../../../src/duration";
import { renamedOption } from "../../../../src/renamed";
import { useStraitClient } from "../context";
import { calling, hookError } from "../errors";

/**
 * Result from {@link useStraitConnection}.
 */
export type UseStraitConnectionResult = {
  readonly isConnected: boolean;
  readonly error: StraitError | null;
};

/** Options for {@link useStraitConnection}. */
export type UseStraitConnectionOptions = {
  /** How often to check: milliseconds, or a duration such as `"30s"`. Default: `"30s"`. */
  readonly pollInterval?: Duration;
};

/** The milliseconds between two checks, or the error of an option that is wrong. */
const intervalOf = (
  options: UseStraitConnectionOptions
): number | StraitError => {
  const renamed = renamedOption("connection", options, "useStraitConnection");
  const read =
    renamed ??
    readDuration("pollInterval", options.pollInterval ?? "30s", {
      least: 1,
      most: LONGEST_TIMER_MS,
    });
  return typeof read === "number"
    ? read
    : hookError("strait.invalid_config", `${read.what}. ${read.fix}`, {
        field: "pollInterval",
      });
};

/**
 * Checks that the Strait API answers, with `GET /health` through the client, again every `pollInterval`. Useful
 * for a connection indicator in dashboards. With a wrong option it does not check, and `error` says why.
 *
 * @returns Whether the last check succeeded, and its error.
 *
 * @example
 * ```tsx
 * function ConnectionIndicator() {
 *   const { isConnected } = useStraitConnection();
 *   return <span>{isConnected ? "Connected" : "Disconnected"}</span>;
 * }
 * ```
 */
export const useStraitConnection = (
  options: UseStraitConnectionOptions = {}
): UseStraitConnectionResult => {
  const client = useStraitClient();
  const interval = intervalOf(options);
  const usable = typeof interval === "number";
  const query = useQuery<unknown, StraitError>({
    queryKey: ["strait", "health"],
    queryFn: () => calling(() => client.health.check()),
    enabled: usable,
    refetchInterval: usable ? interval : false,
    retry: false,
  });
  return usable
    ? { isConnected: query.isSuccess, error: query.error }
    : { isConnected: false, error: interval };
};
