import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { render, type RenderOptions } from "@testing-library/react";

import { StraitProvider } from "../src/provider";

/**
 * Minimal stub of the StraitClient surface used by hooks. We deliberately
 * type as `any` to avoid pulling in @strait/ts during tests, which would
 * require building it first.
 */
// biome-ignore lint/suspicious/noExplicitAny: minimal mock for tests
export type MockOperations = Record<string, (input?: any) => Promise<unknown>>;

export type MockClientConfig = {
  readonly baseUrl?: string;
  readonly authToken?: string;
};

/**
 * Builds a mock client compatible with the StraitProvider. Provide a map of
 * operation handlers; missing ones will throw when called.
 */
export const makeMockClient = (
  ops: MockOperations = {},
  config: MockClientConfig = {}
) => {
  const operationsPromise = new Proxy(ops, {
    get: (target, prop) => {
      const key = prop as string;
      if (key in target) {
        return target[key];
      }
      return () =>
        Promise.reject(
          new Error(`No mock handler registered for operation: ${key}`)
        );
    },
  });

  const authToken = config.authToken ?? "mock-token";

  return {
    operationsPromise,
    config: {
      baseUrl: config.baseUrl ?? "https://mock.strait.dev",
    },
    getAuthHeaders: (): Record<string, string> =>
      authToken ? { Authorization: `Bearer ${authToken}` } : {},
  };
};

export type MakeProviderOptions = {
  // biome-ignore lint/suspicious/noExplicitAny: mock client shape
  readonly client?: any;
  readonly queryClient?: QueryClient;
};

/**
 * Creates a wrapper that supplies StraitProvider context for hook tests.
 */
export const makeWrapper = (options?: MakeProviderOptions) => {
  const queryClient =
    options?.queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
  const client = options?.client ?? makeMockClient();
  return ({ children }: { readonly children: ReactNode }) => (
    <StraitProvider client={client} queryClient={queryClient}>
      {children}
    </StraitProvider>
  );
};

/**
 * Renders a component wrapped in StraitProvider for component-level tests.
 */
export const renderWithProvider = (
  ui: ReactNode,
  options?: MakeProviderOptions & Omit<RenderOptions, "wrapper">
) => {
  const { client, queryClient, ...renderOptions } = options ?? {};
  return render(ui, {
    wrapper: makeWrapper({ client, queryClient }),
    ...renderOptions,
  });
};

/**
 * Builds a ReadableStream emitting SSE-formatted chunks. Each entry becomes
 * one `data: {payload}\n\n` event.
 */
export const makeSseStream = (chunks: readonly unknown[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        const data =
          typeof chunk === "string" ? chunk : JSON.stringify(chunk);
        controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      }
      controller.close();
    },
  });
};

/**
 * Helper to flush microtasks and rAF.
 */
export const flushAsync = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
