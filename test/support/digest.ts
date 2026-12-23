import { createHash } from "node:crypto";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";

const hash = (algorithm: Digest.Algorithm, data: Uint8Array) =>
  createHash(algorithm.name.replace("-", "").toLowerCase()).update(data);

/**
 * The same digests as `Digest.layerWebCrypto`, without a thread. WebCrypto ends two digests in any order, so the
 * branches of an `all` may save in any order: here they always save in the order they started.
 */
export const syncDigest: Layer.Layer<Digest.Digest> = Layer.succeed(
  Digest.Digest,
  {
    digest: (algorithm, data) =>
      Effect.sync(() => new Uint8Array(hash(algorithm, data).digest())),
    digestHex: (algorithm, data) =>
      Effect.sync(() => hash(algorithm, data).digest("hex")),
  }
);
