import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";

describe("listAll auto-pagination", () => {
  test("listAllJobs exists on the client", () => {
    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: () => Promise.resolve(new Response("{}")) }
    );

    expect(typeof (client as Record<string, unknown>).listAllJobs).toBe(
      "function"
    );
  });

  test("listAllRuns exists on the client", () => {
    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: () => Promise.resolve(new Response("{}")) }
    );

    expect(typeof (client as Record<string, unknown>).listAllRuns).toBe(
      "function"
    );
  });

  test("listAllJobs returns an AsyncGenerator", () => {
    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: () => Promise.resolve(new Response("{}")) }
    );

    const gen = (
      client as unknown as Record<string, (...args: unknown[]) => unknown>
    ).listAllJobs({});
    expect(gen).toBeDefined();
    // Verify it's an async iterable
    expect(Symbol.asyncIterator in (gen as object)).toBe(true);
  });
});
