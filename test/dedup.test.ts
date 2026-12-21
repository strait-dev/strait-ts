import { describe, expect, test } from "bun:test";

import { createDedupFetch } from "../src/internal/http/dedup";
import type { FetchLike } from "../src/runtime";

describe("createDedupFetch", () => {
  test("concurrent identical GETs produce only one fetch call", async () => {
    let callCount = 0;
    const baseFetch: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(Response.json({ ok: true }));
    };

    const dedupFetch = createDedupFetch(baseFetch);

    const [r1, r2, r3] = await Promise.all([
      dedupFetch("https://api.test/data"),
      dedupFetch("https://api.test/data"),
      dedupFetch("https://api.test/data"),
    ]);

    expect(callCount).toBe(1);

    const b1 = await r1.json();
    const b2 = await r2.json();
    const b3 = await r3.json();
    expect(b1).toEqual({ ok: true });
    expect(b2).toEqual({ ok: true });
    expect(b3).toEqual({ ok: true });
  });

  test("POST requests are never deduplicated", async () => {
    let callCount = 0;
    const baseFetch: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(new Response("ok"));
    };

    const dedupFetch = createDedupFetch(baseFetch);

    await Promise.all([
      dedupFetch("https://api.test/data", { method: "POST" }),
      dedupFetch("https://api.test/data", { method: "POST" }),
    ]);

    expect(callCount).toBe(2);
  });

  test("different URLs are not coalesced", async () => {
    let callCount = 0;
    const baseFetch: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(new Response("ok"));
    };

    const dedupFetch = createDedupFetch(baseFetch);

    await Promise.all([
      dedupFetch("https://api.test/a"),
      dedupFetch("https://api.test/b"),
    ]);

    expect(callCount).toBe(2);
  });

  test("second caller gets cloned response", async () => {
    const baseFetch: FetchLike = () =>
      Promise.resolve(Response.json({ value: 42 }));

    const dedupFetch = createDedupFetch(baseFetch);

    const [r1, r2] = await Promise.all([
      dedupFetch("https://api.test/same"),
      dedupFetch("https://api.test/same"),
    ]);

    // Both should be independently readable
    const b1 = await r1.json();
    const b2 = await r2.json();
    expect(b1).toEqual({ value: 42 });
    expect(b2).toEqual({ value: 42 });
  });

  test("key is cleaned up after resolution", async () => {
    let callCount = 0;
    const baseFetch: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(new Response("ok"));
    };

    const dedupFetch = createDedupFetch(baseFetch);

    // First call
    await dedupFetch("https://api.test/data");
    expect(callCount).toBe(1);

    // Second call after first resolved -- should make a new request
    await dedupFetch("https://api.test/data");
    expect(callCount).toBe(2);
  });

  test("handles URL objects correctly", async () => {
    let capturedUrl = "";
    const baseFetch: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(new Response("ok"));
    };

    const dedupFetch = createDedupFetch(baseFetch);
    await dedupFetch(new URL("https://api.test/path"));
    expect(capturedUrl).toBe("https://api.test/path");
  });
});
