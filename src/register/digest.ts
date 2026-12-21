/**
 * SHA-256 on WebCrypto for the code version hash, closed over by the registration entries so their Effects need no
 * service from the caller. Internal: in no entry.
 *
 * @module
 */
import type { Effect as EffectType } from "effect";
import { Effect, ManagedRuntime } from "effect";
import { Digest } from "effect/crypto";

const runtime = ManagedRuntime.make(Digest.layerWebCrypto);

/** Gives `effect` the `Digest` of WebCrypto. */
export const withDigest = <A, E>(
  effect: EffectType.Effect<A, E, Digest.Digest>
): EffectType.Effect<A, E> =>
  Effect.flatMap(runtime.contextEffect, (context) =>
    Effect.provide(effect, context)
  );
