/**
 * What an error of the network says: the reason in plain words and the host, with the error of the runtime as its
 * cause, and never the API key or the query.
 */
import { describe, expect, test } from "bun:test";
import { inspect as nodeInspect } from "node:util";
import { inspect } from "bun";
import { RunId } from "../../src/client/ids";
import { causeWithout, networkReason } from "../../src/client/network-error";
import type { FetchLike } from "../../src/client/promise";
import { createClient } from "../../src/client/promise";
import { hang, withApi } from "../support/contract-api";
import { API_KEY, collect, FLAVORS, rejection } from "./flavors";

const RUN_ID = RunId("run_1");
const RUN = { path: { run_id: RUN_ID } };

const coded = (code: string) => Object.assign(new Error("x"), { code });

test("says why in plain words, for the errors of each runtime", () => {
  for (const [cause, reason] of [
    // Node: the reason is the cause of "fetch failed".
    [
      new TypeError("fetch failed", { cause: coded("ECONNREFUSED") }),
      "the connection was refused (ECONNREFUSED)",
    ],
    [
      new TypeError("fetch failed", {
        cause: new AggregateError([coded("ECONNREFUSED")], "x"),
      }),
      "the connection was refused (ECONNREFUSED)",
    ],
    [coded("ENOTFOUND"), "the host was not found (ENOTFOUND)"],
    [coded("EAI_AGAIN"), "the host was not found (EAI_AGAIN)"],
    [
      coded("DEPTH_ZERO_SELF_SIGNED_CERT"),
      "the certificate of the server was not accepted (DEPTH_ZERO_SELF_SIGNED_CERT)",
    ],
    [
      coded("ERR_TLS_CERT_ALTNAME_INVALID"),
      "the certificate of the server was not accepted (ERR_TLS_CERT_ALTNAME_INVALID)",
    ],
    [
      coded("ERR_SSL_WRONG_VERSION_NUMBER"),
      "no secure connection could be made (TLS) (ERR_SSL_WRONG_VERSION_NUMBER)",
    ],
    [
      coded("UND_ERR_CONNECT_TIMEOUT"),
      "the connection timed out (UND_ERR_CONNECT_TIMEOUT)",
    ],
    [
      coded("EHOSTUNREACH"),
      "the network or the host cannot be reached (EHOSTUNREACH)",
    ],
    [
      coded("ECONNRESET"),
      "the connection was closed before the answer was complete (ECONNRESET)",
    ],
    // Deno: the reason is only in the text.
    [
      new TypeError(
        "error sending request for url (http://a/?q=1): tcp connect error: Connection refused (os error 61)"
      ),
      "the connection was refused",
    ],
    [
      new TypeError("client error (Connect): dns error: failed to lookup"),
      "the host was not found",
    ],
    [
      new TypeError("invalid peer certificate: UnknownIssuer"),
      "the certificate of the server was not accepted",
    ],
    [new DOMException("x", "TimeoutError"), "the connection timed out"],
    // A browser gives no reason, and a user's fetch may throw anything.
    [new TypeError("Failed to fetch"), "the request got no answer"],
    [undefined, "the request got no answer"],
    ["text", "the request got no answer"],
  ] as const) {
    expect(networkReason(cause)).toBe(reason);
  }
});

test("a chain of causes that goes in a circle ends", () => {
  const error = new Error("a");
  error.cause = error;
  expect(networkReason(error)).toBe("the request got no answer");
});

describe("an error of the network", () => {
  const failing = (cause: unknown) => {
    const fetch: FetchLike = () => Promise.reject(cause);
    return createClient({
      baseUrl: "https://api.test/base",
      apiKey: API_KEY,
      fetch,
      retry: { attempts: 0 },
    });
  };

  test("[client-error-cause] says the reason and the host, and keeps the cause", async () => {
    const refused = coded("ECONNREFUSED");
    const error = await rejection(
      failing(refused).runs.list({ query: { cursor: "secret_cursor" } })
    );
    expect(error.code).toBe("strait.transport");
    expect(error.message).toStartWith(
      "GET https://api.test/base/v2/runs failed: the connection was refused (ECONNREFUSED)."
    );
    expect((error as unknown as Error).cause).toBe(refused);
    // The console shows the cause, and an encoded error does not hold it.
    expect(inspect(error)).toContain("ECONNREFUSED");
    expect(JSON.stringify(error)).not.toContain("cause");
    const { stack = "" } = error as unknown as Error;
    for (const secret of [API_KEY, "secret_cursor"]) {
      expect(error.message + stack).not.toContain(secret);
    }
  });

  test("the cause never holds the API key, wherever the fetch of the user put it", async () => {
    const texts = Object.assign(
      new TypeError(`sent Bearer ${API_KEY}`, {
        cause: Object.assign(new Error(API_KEY), { code: "ECONNRESET" }),
      }),
      { status: 7 }
    );
    const request = Object.assign(new Error("lost"), {
      request: new Request("https://api.test", {
        headers: { authorization: API_KEY },
      }),
    });
    const options = Object.assign(new Error("lost"), {
      options: { headers: [`Bearer ${API_KEY}`] },
    });
    for (const thrown of [texts, request, options, `text ${API_KEY}`]) {
      const calls = [
        failing(thrown).runs.get(RUN),
        collect(failing(thrown).subscribe(RUN_ID)),
      ];
      for (const call of calls) {
        // biome-ignore lint/performance/noAwaitInLoops: one call after the other
        const error = (await rejection(call)) as unknown as Error;
        expect(error.cause).toBeDefined();
        expect(
          nodeInspect(error, { depth: 10, showHidden: true })
        ).not.toContain(API_KEY);
      }
    }
    // What is no secret stays.
    const { cause } = (await rejection(
      failing(texts).runs.get(RUN)
    )) as unknown as { readonly cause: Error };
    expect(cause).toMatchObject({
      name: "TypeError",
      message: "sent Bearer <redacted>",
      cause: { code: "ECONNRESET", message: "<redacted>" },
    });
  });

  test("a cause without a secret is the same error, also one that points at itself", () => {
    const error = Object.assign(new Error("a", { cause: { b: [1, null] } }), {
      self: undefined as unknown,
    });
    error.self = error;
    expect(causeWithout(error, ["secret", ""])).toBe(error);
  });

  test("[stream-error-cause] says why a stream could not be opened, and keeps the cause", async () => {
    const refused = new Error("connect ECONNREFUSED");
    const error = await rejection(collect(failing(refused).subscribe(RUN_ID)));
    expect(error.message).toStartWith(
      "The stream of run run_1 could not be opened at api.test: the connection was refused."
    );
    expect((error as unknown as Error).cause).toBe(refused);
  });

  test("a list function of the user keeps its error as the cause", async () => {
    const mine = new Error("mine");
    const error = await rejection(
      collect(failing(mine).paginate(() => Promise.reject(mine)))
    );
    expect((error as unknown as Error).cause).toBe(mine);
  });
});

for (const [flavor, make] of FLAVORS) {
  test(`[client-body-timeout] a call whose body stalls ends with strait.timeout (${flavor})`, async () => {
    await withApi({ "get-run": () => hang(true) }, async (api) => {
      const error = await rejection(
        make({
          baseUrl: api.url,
          timeoutMs: 50,
          retry: { attempts: 1, maxDelayMs: 1 },
        }).runs.get(RUN)
      );
      expect(error.code).toBe("strait.timeout");
      expect(error.message).toContain(
        `got no answer within 50 ms from ${new URL(api.url).host}`
      );
      expect(api.seen).toHaveLength(2);
    });
  });
}
