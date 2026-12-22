import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { create } from "@bufbuild/protobuf";
import { Effect, Layer, Redacted, Result } from "effect";
import { Mac, SecureRandom } from "effect/crypto";

import {
  TaskAssignmentSchema,
  ValueRefSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { refDocument, verifyAssignment } from "../../src/worker/signature";
import { signV1 } from "../serve/harness";

interface Vector {
  readonly body: string;
  readonly name: string;
  readonly now?: number;
  readonly run_id: string;
  readonly secret: string;
  readonly signature_v1: string;
  readonly timestamp: string;
}

const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../contracts/testdata/signing-vectors.json"),
    "utf8"
  )
) as { readonly run_vectors: Vector[]; readonly run_rejected: Vector[] };

const MacLive = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

const check = (vector: Vector, secrets: readonly string[]) =>
  Effect.runPromise(
    verifyAssignment(
      create(TaskAssignmentSchema, {
        runId: vector.run_id,
        payloadJson: new TextEncoder().encode(vector.body),
        hmacTimestamp: vector.timestamp,
        hmacSignature: vector.signature_v1,
      }),
      secrets.map((secret) => Redacted.make(secret)),
      vector.now ?? Number(vector.timestamp)
    ).pipe(Effect.result, Effect.provide(MacLive))
  );

describe("worker assignment signatures (signing-vectors.json)", () => {
  for (const vector of vectors.run_vectors) {
    test(`accepts the run vector "${vector.name}"`, async () => {
      expect(Result.isSuccess(await check(vector, [vector.secret]))).toBe(true);
    });
    test(`accepts the run vector "${vector.name}" when its secret is the second of a rotation`, async () => {
      expect(
        Result.isSuccess(await check(vector, ["whsec_old", vector.secret]))
      ).toBe(true);
    });
  }
  for (const vector of vectors.run_rejected) {
    test(`refuses the run vector "${vector.name}"`, async () => {
      expect(Result.isFailure(await check(vector, [vector.secret]))).toBe(true);
    });
  }

  test("signs a payload reference as the JSON document the gateway writes", async () => {
    const ref = create(ValueRefSchema, {
      uri: "strait-value://01h<x>&",
      sizeBytes: 5_000_000n,
      sha256: Uint8Array.from({ length: 32 }, (_, i) => i),
    });
    expect(await Effect.runPromise(refDocument(ref))).toBe(
      '{"key":"strait-value://01h\\u003cx\\u003e\\u0026","size":5000000,"sha256":"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"}'
    );
  });

  test("a call with a payload reference is signed over the reference, so a changed one is refused", async () => {
    const secret = "whsec_reference";
    const timestamp = "1700000000";
    const call = async (uri: string, signedUri: string) => {
      const refOf = (each: string) =>
        create(ValueRefSchema, {
          uri: each,
          sizeBytes: 3n,
          sha256: new Uint8Array(32),
        });
      const document = await Effect.runPromise(refDocument(refOf(signedUri)));
      return Effect.runPromise(
        verifyAssignment(
          create(TaskAssignmentSchema, {
            runId: "run_1",
            payloadRef: refOf(uri),
            hmacTimestamp: timestamp,
            hmacSignature: await signV1(secret, timestamp, "run_1", document),
          }),
          [Redacted.make(secret)],
          Number(timestamp)
        ).pipe(Effect.result, Effect.provide(MacLive))
      );
    };
    const mine = "strait-value://mine";
    expect(Result.isSuccess(await call(mine, mine))).toBe(true);
    expect(Result.isFailure(await call("strait-value://other", mine))).toBe(
      true
    );
  });
});
