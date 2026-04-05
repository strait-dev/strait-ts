import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

describe("schema validation toggle", () => {
  test("with validateSchemas: true, invalid response throws DecodeError", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ status: 42 }), { status: 200 }),
      );

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl },
    );

    await expect(
      client.operationsPromise.getHealth({}),
    ).rejects.toMatchObject({ _tag: "DecodeError" });
  });

  test("with validateSchemas: false, invalid response passes through", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ status: 42 }), { status: 200 }),
      );

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        validateSchemas: false,
      },
      { fetch: fetchImpl },
    );

    const result = await client.operationsPromise.getHealth({});
    expect(result).toEqual({ status: 42 });
  });

  test("defaults to validateSchemas: true", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ invalid: "data" }), { status: 200 }),
      );

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl },
    );

    await expect(
      client.operationsPromise.getHealth({}),
    ).rejects.toMatchObject({ _tag: "DecodeError" });
  });
});
