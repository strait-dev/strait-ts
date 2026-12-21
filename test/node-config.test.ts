/**
 * The environment of a Strait app (`@strait/ts/node`): what the CLI sets in dev and a host sets in production. There
 * is no config file.
 */
import { describe, expect, test } from "bun:test";
import { RunId } from "../src/client/ids";
import type { FetchLike } from "../src/client/promise";
import { createClientFromEnv, readStraitEnv } from "../src/node/index";

describe("the Strait environment", () => {
  test("readStraitEnv reads STRAIT_API_URL, STRAIT_API_KEY, STRAIT_WORKER_ADDR, STRAIT_SIGNING_SECRET and STRAIT_CODE_VERSION", () => {
    expect(
      readStraitEnv({
        STRAIT_API_URL: "http://localhost:8080",
        STRAIT_API_KEY: "strait_dev_key",
        STRAIT_WORKER_ADDR: "localhost:50051",
        STRAIT_SIGNING_SECRET: "whsec_dev",
        STRAIT_CODE_VERSION: "2026-12-21.1",
        STRAIT_TIMEOUT_MS: "5000",
      })
    ).toEqual({
      apiUrl: "http://localhost:8080",
      apiKey: "strait_dev_key",
      workerAddress: "localhost:50051",
      signingSecret: "whsec_dev",
      codeVersion: "2026-12-21.1",
      timeoutMs: 5000,
    });
  });

  test("readStraitEnv falls back to STRAIT_BASE_URL, then to the hosted API, and treats blank values as unset", () => {
    expect(
      readStraitEnv({ STRAIT_BASE_URL: "https://old.example.com" }).apiUrl
    ).toBe("https://old.example.com");
    expect(readStraitEnv({ STRAIT_API_KEY: "" })).toEqual({
      apiUrl: "https://api.strait.dev",
      apiKey: undefined,
      workerAddress: undefined,
      signingSecret: undefined,
      codeVersion: undefined,
      timeoutMs: undefined,
    });
  });

  test("a STRAIT_TIMEOUT_MS that is not a whole number throws strait.invalid_config", () => {
    expect(() => readStraitEnv({ STRAIT_TIMEOUT_MS: "soon" })).toThrow(
      "STRAIT_TIMEOUT_MS"
    );
  });

  test("createClientFromEnv without STRAIT_API_KEY throws with the fix", () => {
    expect(() => createClientFromEnv({ env: {} })).toThrow(
      "STRAIT_API_KEY is not set"
    );
  });

  test("createClientFromEnv makes a v2 client on STRAIT_API_URL with the key", async () => {
    let url = "";
    let authorization = "";
    const fetch: FetchLike = (input, init) => {
      url = input instanceof Request ? input.url : String(input);
      authorization =
        new Headers(
          input instanceof Request ? input.headers : init?.headers
        ).get("authorization") ?? "";
      return Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
    };
    const client = createClientFromEnv({
      env: { STRAIT_API_URL: "https://strait.dev/", STRAIT_API_KEY: "rt_123" },
      fetch,
    });
    const response = await client.sdk.heartbeat({
      path: { run_id: RunId("run-1") },
    });
    expect(response).toEqual({ status: "ok" });
    expect(url).toBe("https://strait.dev/v2/sdk/runs/run-1/heartbeat");
    expect(authorization).toBe("Bearer rt_123");
  });
});
