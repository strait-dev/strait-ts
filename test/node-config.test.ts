/**
 * The environment of a Strait app (`@strait/ts/node`): what the CLI sets in dev and a host sets in production. There
 * is no config file.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import type { FetchLike } from "../src/client/promise";
import { defineApp } from "../src/definition/app";
import { defineJob } from "../src/job/define";
import { readStraitEnv, registerFromEnv } from "../src/node/index";

const app = defineApp({
  jobs: [defineJob({ slug: "send-email", input: Schema.Unknown }, () => null)],
});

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
      allowHttp: false,
      apiUrl: "http://localhost:8080",
      apiKey: "strait_dev_key",
      workerAddress: "localhost:50051",
      signingSecret: "whsec_dev",
      codeVersion: "2026-12-21.1",
      timeoutMs: 5000,
    });
  });

  test("readStraitEnv falls back to STRAIT_BASE_URL, has no URL without either, and treats blank values as unset", () => {
    expect(
      readStraitEnv({ STRAIT_BASE_URL: "https://old.example.com" }).apiUrl
    ).toBe("https://old.example.com");
    expect(readStraitEnv({ STRAIT_API_KEY: "" })).toEqual({
      allowHttp: false,
      apiUrl: undefined,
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

  test("registerFromEnv without STRAIT_API_KEY rejects with the fix", async () => {
    const error = await registerFromEnv(app, {
      url: "http://localhost:3000/api/strait",
      env: {},
    }).catch((thrown: unknown) => thrown);
    expect(String(error)).toContain("STRAIT_API_KEY is not set");
  });

  test("registerFromEnv without STRAIT_API_URL rejects with the fix, and sends nothing", async () => {
    let sent = 0;
    const error = await registerFromEnv(app, {
      url: "http://localhost:3000/api/strait",
      env: { STRAIT_API_KEY: "strait_dev_key" },
      fetch: () => {
        sent += 1;
        return Promise.resolve(new Response(null, { status: 500 }));
      },
    }).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({
      code: "strait.invalid_config",
      field: "STRAIT_API_URL",
    });
    expect(String(error)).toContain("STRAIT_API_URL is not set");
    expect(sent).toBe(0);
  });

  test("registerFromEnv uses the URL, the key and the timeout of its own environment", async () => {
    const seen: { url: string; authorization: string | null }[] = [];
    const answer: FetchLike = (input, init) => {
      const request = new Request(input, init);
      seen.push({
        url: request.url,
        authorization: request.headers.get("authorization"),
      });
      return Promise.resolve(Response.json({ data: [], has_more: false }));
    };
    const register = (over: Record<string, string>, fetch: FetchLike) =>
      registerFromEnv(app, {
        url: "http://localhost:3000/api/strait",
        env: {
          STRAIT_API_URL: "https://strait.dev/",
          STRAIT_API_KEY: "strait_env",
          ...over,
        },
        fetch,
      }).catch((thrown: unknown) => thrown);
    await register({}, answer);
    expect(seen[0]).toEqual({
      url: "https://strait.dev/v2/me",
      authorization: "Bearer strait_env",
    });
    const late = await register(
      { STRAIT_TIMEOUT_MS: "1" },
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted"))
          );
        })
    );
    expect(late).toMatchObject({ code: "strait.timeout" });
    expect(String(late)).toContain("within 1 ms");
  });
});
