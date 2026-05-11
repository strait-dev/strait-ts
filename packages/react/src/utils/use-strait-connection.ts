import { useStraitClient } from "../context";
import { useSSE } from "../sse/use-sse";

/**
 * Result from {@link useStraitConnection}.
 */
export type UseStraitConnectionResult = {
  readonly isConnected: boolean;
  readonly error: unknown;
};

/**
 * Monitors the SSE connection health to the Strait API.
 *
 * Connects to the health stream endpoint and reports connection status.
 * Useful for showing a connection indicator in dashboards.
 *
 * @returns Connection status and any errors.
 *
 * @example
 * ```tsx
 * function ConnectionIndicator() {
 *   const { isConnected } = useStraitConnection();
 *   return <span>{isConnected ? "Connected" : "Disconnected"}</span>;
 * }
 * ```
 */
export const useStraitConnection = (): UseStraitConnectionResult => {
  const client = useStraitClient();
  const { baseUrl } = client.config;
  const authHeaders = client.getAuthHeaders();

  const sseUrl = baseUrl ? `${baseUrl}/health` : null;

  const { isConnected, error } = useSSE(sseUrl, {
    transport: "fetch",
    headers:
      Object.keys(authHeaders).length > 0 ? authHeaders : undefined,
  });

  return { isConnected, error };
};
