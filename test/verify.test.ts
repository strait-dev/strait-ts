import { describe, expect, test } from "bun:test";
import { file } from "bun";
import { Effect, ManagedRuntime } from "effect";
import vectors from "../contracts/testdata/signing-vectors.json" with {
  type: "json",
};
import { serve } from "../src/serve";
import type { SignatureInput } from "../src/verify";
import {
  SIGNATURE_TOLERANCE_SECONDS,
  SignatureRefusal,
  VerifierLive,
  verifySignature,
} from "../src/verify";
import {
  SECRET as HARNESS_SECRET,
  IDEMPOTENCY_KEY,
  recordingJob,
  signedCall,
  signV1,
} from "./serve/harness";

const PLAIN_COMPARE = /[=]==\s*(?:tag|signature|expected)/u;
const STABLE_CODE = /^strait\.[a-z_]+$/u;

const bytes = (text: string) => new TextEncoder().encode(text);

const runtime = ManagedRuntime.make(VerifierLive);

const verify = (input: SignatureInput) =>
  runtime.runPromise(verifySignature(input));

const refusal = (input: SignatureInput) =>
  runtime
    .runPromise(Effect.flip(verifySignature(input)))
    .then((error) => error.reason);

const NOW = 1_700_000_000;
const SECRET = "whsec_test_key_0123456789";
const RUN_ID = "run_123";
const BODY = '{"hello":"world"}';

const signed = async (
  overrides: Partial<SignatureInput> & {
    readonly signWith?: string;
    readonly signedAt?: number;
  } = {}
) => {
  const timestamp = String(overrides.signedAt ?? NOW);
  const signature = await signV1(
    overrides.signWith ?? SECRET,
    timestamp,
    RUN_ID,
    BODY
  );
  return {
    secrets: [SECRET],
    timestamp,
    runId: RUN_ID,
    body: bytes(BODY),
    signatures: [signature],
    now: NOW,
    ...overrides,
  } satisfies SignatureInput;
};

describe("signing-vectors.json (CRY-010, SDK-065)", () => {
  test("SDK-065: the pinned vectors file has every group the verifier is checked against", () => {
    expect(vectors.tolerance_seconds).toBe(SIGNATURE_TOLERANCE_SECONDS);
    expect(vectors.vectors.length).toBeGreaterThan(0);
    expect(vectors.rejected.length).toBeGreaterThan(0);
    expect(vectors.run_vectors.length).toBeGreaterThan(0);
    expect(vectors.run_rejected.length).toBeGreaterThan(0);
  });

  for (const vector of vectors.vectors) {
    test(`CRY-010: accepts vector "${vector.name}"`, async () => {
      const verified = await verify({
        secrets: [vector.secret],
        timestamp: vector.timestamp,
        body: bytes(vector.body),
        signatures: [vector.signature_v1],
        now: Number(vector.timestamp),
      });
      expect(verified.timestamp).toBe(Number(vector.timestamp));
    });
  }

  for (const vector of vectors.rejected) {
    test(`CRY-010: refuses vector "${vector.name}" with ${vector.error}`, async () => {
      const reason = await refusal({
        secrets: [vector.secret],
        timestamp: vector.timestamp,
        body: bytes(vector.body),
        signatures: [vector.signature_v1],
        now: vector.now,
      });
      expect(reason).toBe(vector.error as typeof reason);
    });
  }

  for (const vector of vectors.run_vectors) {
    test(`CRY-010: accepts run vector "${vector.name}"`, async () => {
      const verified = await verify({
        secrets: [vector.secret],
        timestamp: vector.timestamp,
        runId: vector.run_id,
        body: bytes(vector.body),
        signatures: [vector.signature_v1],
        now: Number(vector.timestamp),
      });
      expect(verified.runId).toBe(vector.run_id);
    });
  }

  for (const vector of vectors.run_rejected) {
    test(`CRY-010: refuses run vector "${vector.name}" with ${vector.error}`, async () => {
      const reason = await refusal({
        secrets: [vector.secret],
        timestamp: vector.timestamp,
        runId: vector.run_id,
        body: bytes(vector.body),
        signatures: [vector.signature_v1],
        now: vector.now,
      });
      expect(reason).toBe(vector.error as typeof reason);
    });
  }

  test("CRY-010: the test signer agrees with every run vector", async () => {
    for (const vector of vectors.run_vectors) {
      expect(
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        await signV1(
          vector.secret,
          vector.timestamp,
          vector.run_id,
          vector.body
        )
      ).toBe(vector.signature_v1);
    }
  });
});

describe("the verifier rows", () => {
  test("SDK-049: a valid signature is accepted", async () => {
    expect(await verify(await signed())).toEqual({
      runId: RUN_ID,
      timestamp: NOW,
    });
  });

  test("SDK-050: a signature made with the wrong secret is refused", async () => {
    expect(await refusal(await signed({ signWith: "whsec_wrong" }))).toBe(
      "bad_signature"
    );
  });

  test("SDK-051: a missing signature header or timestamp header is refused", async () => {
    expect(await refusal(await signed({ signatures: [] }))).toBe(
      "missing_header"
    );
    expect(
      await refusal(await signed({ signatures: [undefined, undefined] }))
    ).toBe("missing_header");
    expect(await refusal(await signed({ timestamp: undefined }))).toBe(
      "missing_header"
    );
    expect(await refusal(await signed({ timestamp: "" }))).toBe(
      "missing_header"
    );
  });

  test("SDK-052: a signature header without the v1= prefix is refused", async () => {
    const good = await signed();
    const hex = (good.signatures[0] as string).slice(3);
    for (const header of [
      hex,
      `v2=${hex}`,
      `t=${NOW},v1=${hex}`,
      `sha256=${hex}`,
      `V1=${hex}`,
      `v1=${hex.toUpperCase()}`,
      `v1=${hex} `,
      "v1=",
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      expect(await refusal({ ...good, signatures: [header] })).toBe(
        "malformed_header"
      );
    }
  });

  test("SDK-053: a body changed by one byte is refused", async () => {
    const good = await signed();
    const body = bytes(BODY);
    body[2] = ((body[2] as number) + 1) % 256;
    expect(await refusal({ ...good, body })).toBe("bad_signature");
    expect(await refusal({ ...good, body: bytes(`${BODY} `) })).toBe(
      "bad_signature"
    );
  });

  test("SDK-054: a timestamp ten minutes old is refused as stale", async () => {
    expect(await refusal(await signed({ signedAt: NOW - 600 }))).toBe("stale");
  });

  test("SDK-055: a timestamp exactly at the window is accepted and one second past it is refused", async () => {
    const atEdge = await signed({
      signedAt: NOW - SIGNATURE_TOLERANCE_SECONDS,
    });
    expect((await verify(atEdge)).timestamp).toBe(
      NOW - SIGNATURE_TOLERANCE_SECONDS
    );
    const futureEdge = await signed({
      signedAt: NOW + SIGNATURE_TOLERANCE_SECONDS,
    });
    expect((await verify(futureEdge)).timestamp).toBe(
      NOW + SIGNATURE_TOLERANCE_SECONDS
    );
    expect(
      await refusal(
        await signed({ signedAt: NOW - SIGNATURE_TOLERANCE_SECONDS - 1 })
      )
    ).toBe("stale");
    expect(
      await refusal(
        await signed({ signedAt: NOW + SIGNATURE_TOLERANCE_SECONDS + 1 })
      )
    ).toBe("stale");
  });

  test("SDK-056: a timestamp one hour in the future is refused", async () => {
    expect(await refusal(await signed({ signedAt: NOW + 3600 }))).toBe("stale");
  });

  test("SDK-057: a timestamp that is not a base-10 integer is refused", async () => {
    const good = await signed();
    for (const timestamp of [
      "abc",
      "1.7e9",
      "0x6553f100",
      " 1700000000",
      "1700000000 ",
      "1_700_000_000",
      "99999999999999999999",
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      expect(await refusal({ ...good, timestamp })).toBe("malformed_header");
    }
  });

  test("SDK-058: a replay inside the window verifies again (no nonce store)", async () => {
    const call = await signed();
    expect(await verify(call)).toEqual(await verify(call));
  });

  test("SDK-058: the same signed job call sent twice runs twice and the handler gets the same idempotency key", async () => {
    const { job, calls } = recordingJob("j", () => "ok");
    const handler = serve({ jobs: [job], signingSecret: HARNESS_SECRET });
    const call = await signedCall({ job: "j" });
    for (let i = 0; i < 2; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const response = await handler(
        new Request(call.url, {
          method: "POST",
          headers: call.headers,
          body: call.body as BodyInit,
        })
      );
      expect(response.status).toBe(200);
    }
    expect(calls.map((recorded) => recorded.ctx.idempotencyKey)).toEqual([
      IDEMPOTENCY_KEY,
      IDEMPOTENCY_KEY,
    ]);
  });

  test("SDK-059: during a rotation both secrets are accepted, and the old one is refused once it is dropped", async () => {
    const OLD = "whsec_old";
    const NEW = "whsec_new";
    const byOld = await signed({ signWith: OLD });
    const byNew = await signed({ signWith: NEW });
    expect((await verify({ ...byOld, secrets: [NEW, OLD] })).runId).toBe(
      RUN_ID
    );
    expect((await verify({ ...byNew, secrets: [NEW, OLD] })).runId).toBe(
      RUN_ID
    );
    expect(await refusal({ ...byOld, secrets: [NEW] })).toBe("bad_signature");
    // The sender rotates too: X-Strait-Signature-Previous carries the signature made with the old secret.
    expect(
      (
        await verify({
          ...byNew,
          secrets: [OLD],
          signatures: [byNew.signatures[0], byOld.signatures[0]],
        })
      ).runId
    ).toBe(RUN_ID);
  });

  test("SDK-059: serve() takes a call whose new signature it cannot check yet by its X-Strait-Signature-Previous or X-Strait-Signature-Old", async () => {
    const { job, calls } = recordingJob("j", () => "ok");
    const handler = serve({ jobs: [job], signingSecret: HARNESS_SECRET });
    const call = await signedCall({ job: "j", secret: "whsec_brand_new" });
    const send = (headers: Record<string, string>) =>
      handler(
        new Request(call.url, {
          method: "POST",
          headers: { ...call.headers, ...headers },
          body: call.body as BodyInit,
        })
      );
    expect((await send({})).status).toBe(401);
    const old = await signV1(
      HARNESS_SECRET,
      call.headers["x-strait-timestamp"] as string,
      call.headers["x-run-id"] as string,
      call.body
    );
    expect((await send({ "x-strait-signature-previous": old })).status).toBe(
      200
    );
    // The webhooks of the server have the second signature under this name.
    expect((await send({ "x-strait-signature-old": old })).status).toBe(200);
    const wrong = `v1=${"0".repeat(64)}`;
    expect((await send({ "x-strait-signature-old": wrong })).status).toBe(401);
    expect(calls).toHaveLength(2);
  });

  test("SDK-060: the compare is WebCrypto's constant-time verify, not ===", async () => {
    const source = await file(
      new URL("../src/verify/index.ts", import.meta.url)
    ).text();
    expect(source).toContain("mac.verify(");
    expect(source).not.toMatch(PLAIN_COMPARE);
    const good = await signed();
    const hex = (good.signatures[0] as string).slice(3);
    // A signature that matches in every byte but the last is refused like one that matches in none.
    const lastWrong = `v1=${hex.slice(0, -1)}${hex.endsWith("0") ? "1" : "0"}`;
    const firstWrong = `v1=${hex.startsWith("0") ? "1" : "0"}${hex.slice(1)}`;
    expect(await refusal({ ...good, signatures: [lastWrong] })).toBe(
      "bad_signature"
    );
    expect(await refusal({ ...good, signatures: [firstWrong] })).toBe(
      "bad_signature"
    );
  });

  test("SDK-061: an empty secret refuses to verify", async () => {
    expect(await refusal(await signed({ secrets: [""] }))).toBe(
      "missing_secret"
    );
    expect(await refusal(await signed({ secrets: [] }))).toBe("missing_secret");
  });

  test("every refusal has a stable code and a message that says the fix, with no secret in it", () => {
    for (const reason of [
      "missing_secret",
      "missing_header",
      "malformed_header",
      "stale",
      "bad_signature",
    ] as const) {
      const error = SignatureRefusal.of(reason);
      expect(error._tag).toBe("SignatureRefusal");
      expect(error.code).toMatch(STABLE_CODE);
      expect(error.message.length).toBeGreaterThan(40);
      expect(error.message).not.toContain(SECRET);
    }
  });

  test("the Clock is the default time source", async () => {
    const now = Math.floor(Date.now() / 1000);
    const call = await signed({ signedAt: now, now: undefined });
    expect((await verify(call)).timestamp).toBe(now);
  });
});
