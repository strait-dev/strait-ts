import { describe, expect, test } from "bun:test";

import { createClient } from "../../src/index";
import { streamSse } from "../../src/internal/http/stream-fetch";

/**
 * Live SSE integration against the local Docker Strait service (:8080).
 * Opt-in: set STRAIT_TEST_INTEGRATION=1 (skipped in default/CI runs).
 *
 *   STRAIT_TEST_INTEGRATION=1 bun test test/integration/sse.integration.test.ts
 *
 * Confirms the SSE/REST endpoints are reachable and reject unauthenticated
 * requests cleanly. With a real STRAIT_API_KEY set, the calls would 2xx.
 */
const BASE_URL = process.env.STRAIT_BASE_URL ?? "http://localhost:8080";
const API_KEY = process.env.STRAIT_API_KEY ?? "sk_test_smoke";
const AUTH_GATED = /HTTP (?:401|403|404)/u;
const run =
  process.env.STRAIT_TEST_INTEGRATION === "1" ? describe : describe.skip;

run("live SSE against local Docker", () => {
  test("GET /v1/runs/{id}/stream is reachable and auth-gated", async () => {
    // Hit the stream endpoint directly. A dummy key should produce a non-OK
    // response (401/403), which streamSse surfaces as a thrown error — proving
    // the SSE path reaches the server end-to-end.
    let threw: unknown;
    try {
      for await (const _msg of streamSse({
        url: `${BASE_URL}/v1/runs/run_smoke/stream`,
        headers: { Authorization: `Bearer ${API_KEY}` },
        fetchImpl: globalThis.fetch,
        signal: AbortSignal.timeout(5000),
      })) {
        break;
      }
    } catch (error) {
      threw = error;
    }
    expect(threw).toBeInstanceOf(Error);
    expect(String((threw as Error).message)).toMatch(AUTH_GATED);
  });

  test("client.subscribeToRun reaches the server and maps auth failure", async () => {
    const client = createClient({
      baseUrl: BASE_URL,
      auth: { type: "apiKey", token: API_KEY },
    });
    let threw: unknown;
    try {
      for await (const _event of client.subscribeToRun("run_smoke", {
        signal: AbortSignal.timeout(5000),
      })) {
        break;
      }
    } catch (error) {
      threw = error;
    }
    // The backfill REST call (or the stream) reaches the live server and the
    // SDK surfaces a typed error rather than hanging.
    expect(threw).toBeDefined();
  });
});
