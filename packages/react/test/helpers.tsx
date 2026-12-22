import { QueryClient } from "@tanstack/react-query";
import type { RenderOptions } from "@testing-library/react";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

import type { RunStreamMessage, StraitClient } from "@strait/ts";

import type { StraitStreams } from "../src/context";
import { StraitProvider } from "../src/provider";

/** A handler of one client method, such as `"runs.get"`. */
// biome-ignore lint/suspicious/noExplicitAny: the input of any client method
export type MockHandler = (input?: any) => Promise<unknown>;

/** The calls a mock client received, in order: `"runs.get"` and its input. */
export type MockCall = { readonly method: string; readonly input: unknown };

export type MockClientOptions = {
  /**
   * The messages `client.subscribe(runId)` gives for each run, then the stream ends as when the run has ended.
   * A run that is not listed gives a stream that stays open until the hook lets go.
   */
  readonly messages?: Readonly<Record<string, readonly RunStreamMessage[]>>;
};

/** A client of the v2 shape: `client.<domain>.<method>` calls the handler of `"<domain>.<method>"`. */
export type MockClient = StraitClient & {
  readonly calls: MockCall[];
  readonly subscribed: string[];
  readonly released: string[];
};

/**
 * Builds a mock of the v2 client of `@strait/ts`. A method with no handler rejects, so a test sees a call it did
 * not expect.
 */
export const makeMockClient = (
  handlers: Readonly<Record<string, MockHandler>> = {},
  options: MockClientOptions = {}
): MockClient => {
  const calls: MockCall[] = [];
  const subscribed: string[] = [];
  const released: string[] = [];
  const domain = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method) => (input?: unknown) => {
          const key = `${name}.${String(method)}`;
          calls.push({ method: key, input });
          const handler = handlers[key];
          return handler === undefined
            ? Promise.reject(new Error(`No mock handler for ${key}`))
            : handler(input);
        },
      }
    );
  const subscribe = (runId: string): AsyncIterable<RunStreamMessage> => ({
    [Symbol.asyncIterator]: () => {
      subscribed.push(runId);
      const listed = options.messages?.[runId];
      let index = 0;
      let release: (() => void) | undefined;
      return {
        next: () => {
          if (listed === undefined) {
            // Open until the hook lets go.
            return new Promise<IteratorResult<RunStreamMessage>>((resolve) => {
              release = () => resolve({ done: true, value: undefined });
            });
          }
          const value = listed[index];
          index += 1;
          return Promise.resolve(
            value === undefined
              ? { done: true as const, value: undefined }
              : { done: false as const, value }
          );
        },
        return: () => {
          released.push(runId);
          release?.();
          return Promise.resolve({ done: true as const, value: undefined });
        },
      };
    },
  });
  return new Proxy(
    { calls, subscribed, released, subscribe },
    {
      get: (target, prop) =>
        prop in target
          ? target[prop as keyof typeof target]
          : domain(String(prop)),
    }
  ) as unknown as MockClient;
};

export type MakeProviderOptions = {
  readonly client?: StraitClient;
  readonly queryClient?: QueryClient;
  readonly streams?: StraitStreams;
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
  const streams = options?.streams;
  return ({ children }: { readonly children: ReactNode }) => (
    <StraitProvider
      client={client}
      queryClient={queryClient}
      {...(streams === undefined ? {} : { streams })}
    >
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
  const { client, queryClient, streams, ...renderOptions } = options ?? {};
  return render(ui, {
    wrapper: makeWrapper({
      ...(client === undefined ? {} : { client }),
      ...(queryClient === undefined ? {} : { queryClient }),
      ...(streams === undefined ? {} : { streams }),
    }),
    ...renderOptions,
  });
};

/**
 * Builds a ReadableStream emitting SSE-formatted chunks. Each entry becomes one `data: {payload}\n\n` event. It ends
 * after them, or stays open with `"stays open"`.
 */
export const makeSseStream = (
  chunks: readonly unknown[],
  end: "ends" | "stays open" = "ends"
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        const data = typeof chunk === "string" ? chunk : JSON.stringify(chunk);
        controller.enqueue(encoder.encode(`data: ${data}\n\n`));
      }
      if (end === "ends") {
        controller.close();
      }
    },
  });
};

/** A page of the v2 envelope. */
export const page = <T,>(data: readonly T[], nextCursor?: string) => ({
  data,
  has_more: nextCursor !== undefined,
  ...(nextCursor === undefined ? {} : { next_cursor: nextCursor }),
});

/**
 * Helper to flush microtasks and rAF.
 */
export const flushAsync = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
