import { describe, expect, test } from "bun:test";

import {
  CircuitBreakerOpenError,
  createCircuitBreaker,
} from "../src/composition/circuit-breaker";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createCircuitBreaker", () => {
  test("starts in closed state", () => {
    const breaker = createCircuitBreaker();
    expect(breaker.state()).toBe("closed");
  });

  test("executes function in closed state", async () => {
    const breaker = createCircuitBreaker();
    const result = await breaker.execute(() => Promise.resolve(42));
    expect(result).toBe(42);
  });

  test("transitions to open after failureThreshold consecutive failures", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 3 });

    for (let i = 0; i < 3; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      await breaker
        .execute(() => Promise.reject(new Error("fail")))
        .catch(() => undefined);
    }

    expect(breaker.state()).toBe("open");
    expect(breaker.failures()).toBe(3);
  });

  test("throws CircuitBreakerOpenError in open state", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 2 });

    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);

    await expect(
      breaker.execute(() => Promise.resolve("should not run"))
    ).rejects.toBeInstanceOf(CircuitBreakerOpenError);
  });

  test("transitions from open to half-open after resetTimeoutMs", async () => {
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 20,
    });

    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);
    expect(breaker.state()).toBe("open");

    await sleep(30);
    expect(breaker.state()).toBe("half-open");
  });

  test("transitions from half-open to closed on success", async () => {
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 10,
    });

    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);

    await sleep(15);
    await breaker.execute(() => Promise.resolve("recovered"));
    expect(breaker.state()).toBe("closed");
    expect(breaker.failures()).toBe(0);
  });

  test("transitions from half-open to open on failure", async () => {
    const breaker = createCircuitBreaker({
      failureThreshold: 2,
      resetTimeoutMs: 10,
    });

    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);

    await sleep(15);
    expect(breaker.state()).toBe("half-open");

    await breaker
      .execute(() => Promise.reject(new Error("probe-fail")))
      .catch(() => undefined);
    expect(breaker.state()).toBe("open");
  });

  test("respects halfOpenMaxAttempts limit", async () => {
    const breaker = createCircuitBreaker({
      failureThreshold: 1,
      resetTimeoutMs: 10,
      halfOpenMaxAttempts: 1,
    });

    await breaker
      .execute(() => Promise.reject(new Error("fail")))
      .catch(() => undefined);
    await sleep(15);

    // First probe allowed
    await breaker
      .execute(() => Promise.reject(new Error("probe1")))
      .catch(() => undefined);

    // Second probe should be blocked
    await sleep(15); // wait for half-open again
    await expect(
      breaker.execute(() => Promise.reject(new Error("probe2")))
    ).rejects.toThrow();
  });

  test("resets failure count on success in closed state", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 3 });

    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);
    expect(breaker.failures()).toBe(2);

    await breaker.execute(() => Promise.resolve("ok"));
    expect(breaker.failures()).toBe(0);
  });

  test("manual reset returns to closed state", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 1 });

    await breaker
      .execute(() => Promise.reject(new Error("fail")))
      .catch(() => undefined);
    expect(breaker.state()).toBe("open");

    breaker.reset();
    expect(breaker.state()).toBe("closed");
    expect(breaker.failures()).toBe(0);
  });

  test("failures() returns current consecutive failure count", async () => {
    const breaker = createCircuitBreaker({ failureThreshold: 10 });

    expect(breaker.failures()).toBe(0);
    await breaker
      .execute(() => Promise.reject(new Error("1")))
      .catch(() => undefined);
    expect(breaker.failures()).toBe(1);
    await breaker
      .execute(() => Promise.reject(new Error("2")))
      .catch(() => undefined);
    expect(breaker.failures()).toBe(2);
  });
});
