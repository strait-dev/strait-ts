import { describe, expect, test } from "bun:test";
import type { BackoffConfig } from "../src/worker/reconnect";
import { computeBackoffMs, DEFAULT_BACKOFF } from "../src/worker/reconnect";

describe("computeBackoffMs", () => {
  const noJitter: BackoffConfig = { ...DEFAULT_BACKOFF, jitter: 0 };

  test("starts at initialDelayMs and doubles", () => {
    expect(computeBackoffMs(0, noJitter)).toBe(1000);
    expect(computeBackoffMs(1, noJitter)).toBe(2000);
    expect(computeBackoffMs(2, noJitter)).toBe(4000);
    expect(computeBackoffMs(3, noJitter)).toBe(8000);
    expect(computeBackoffMs(4, noJitter)).toBe(16_000);
  });

  test("caps at maxDelayMs (default 30s)", () => {
    expect(computeBackoffMs(10, noJitter)).toBe(30_000);
    expect(computeBackoffMs(20, noJitter)).toBe(30_000);
  });

  test("applies symmetric jitter", () => {
    // jitter 0.25 → ±25%, so an attempt that would be 4000ms ends up in [3000, 5000]
    const samples: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      samples.push(computeBackoffMs(2));
    }
    const min = Math.min(...samples);
    const max = Math.max(...samples);
    expect(min).toBeGreaterThanOrEqual(3000);
    expect(max).toBeLessThanOrEqual(5000);
    // Values should actually spread (not all identical)
    expect(new Set(samples).size).toBeGreaterThan(10);
  });

  test("never returns negative delays", () => {
    const adversarial: BackoffConfig = {
      initialDelayMs: 100,
      maxDelayMs: 100,
      multiplier: 2,
      jitter: 5, // wildly large jitter
    };
    for (let i = 0; i < 50; i += 1) {
      expect(computeBackoffMs(0, adversarial)).toBeGreaterThanOrEqual(0);
    }
  });
});
