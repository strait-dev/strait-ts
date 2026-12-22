/**
 * Bugs of the hooks that are not fixed yet. See `test/support/known-failure.ts` of the repository.
 */
import { afterEach, describe, expect } from "bun:test";
import { act, renderHook } from "@testing-library/react";

import { knownFailure } from "../../../test/support/known-failure";
import type { UseFetchSSEOptions } from "../src/sse/use-fetch-sse";
import { useFetchSSE } from "../src/sse/use-fetch-sse";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const wait = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/** What the hook gives after a server sent this text and ended the stream. */
const afterStream = async (text: string, options?: UseFetchSSEOptions) => {
  let requests = 0;
  globalThis.fetch = (() => {
    requests += 1;
    return Promise.resolve(new Response(text, { status: 200 }));
  }) as unknown as typeof fetch;
  const { result, unmount } = renderHook(() =>
    useFetchSSE("https://api.test/stream", {
      initialRetryDelay: 1,
      maxRetryDelay: 1,
      ...options,
    })
  );
  await wait(50);
  const { data, connectionState } = result.current;
  unmount();
  return { data, connectionState, requests };
};

describe("useFetchSSE", () => {
  knownFailure(
    "react-sse-multi-line",
    "data over several lines keeps its line breaks",
    {
      observe: () => afterStream("data: one\ndata: two\n\n"),
      today: (seen) => expect(seen.data).toBe("onetwo"),
      wanted: (seen) => expect(seen.data).toBe("one\ntwo"),
    }
  );

  knownFailure("react-sse-no-space", "the space after the colon is optional", {
    observe: () => afterStream('data:{"n":1}\n\n'),
    today: (seen) => {
      expect(seen.connectionState).toBe("connected");
      expect(seen.data).toBeNull();
    },
    wanted: (seen) => expect(seen.data).toEqual({ n: 1 }),
  });

  knownFailure("react-sse-crlf", "lines may end with CRLF", {
    observe: () => afterStream('data: {"n":1}\r\n\r\n'),
    today: (seen) => {
      expect(seen.connectionState).toBe("connected");
      expect(seen.data).toBeNull();
    },
    wanted: (seen) => expect(seen.data).toEqual({ n: 1 }),
  });

  knownFailure(
    "react-sse-ended",
    "a stream the server ended is not shown as connected",
    {
      observe: () => afterStream('data: {"n":1}\n\n'),
      today: (seen) =>
        expect(seen).toEqual({
          data: { n: 1 },
          connectionState: "connected",
          requests: 1,
        }),
      // Opened again, or closed: both are right, connected with nothing behind it is not.
      wanted: (seen) =>
        expect(seen.requests > 1 || seen.connectionState === "closed").toBe(
          true
        ),
    }
  );

  knownFailure(
    "react-sse-handler-throws",
    "an onMessage that throws gets each message once, and the data stays parsed",
    {
      observe: async () => {
        const got: unknown[] = [];
        const { data } = await afterStream('data: {"n":1}\n\n', {
          maxRetries: 0,
          onMessage: (message) => {
            got.push(message);
            if (got.length === 1) {
              throw new Error("a bug of the user");
            }
          },
        });
        return { got, data };
      },
      today: (seen) =>
        expect(seen).toEqual({ got: [{ n: 1 }, '{"n":1}'], data: '{"n":1}' }),
      wanted: (seen) =>
        expect(seen).toEqual({ got: [{ n: 1 }], data: { n: 1 } }),
    }
  );
});
