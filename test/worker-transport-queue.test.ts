import { describe, expect, it } from "bun:test";
import { createAsyncPushQueue } from "../src/worker/transport/queue";

const collect = async <T>(
  iterable: AsyncIterable<T>,
  limit?: number
): Promise<T[]> => {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
    if (limit !== undefined && out.length >= limit) {
      break;
    }
  }
  return out;
};

describe("createAsyncPushQueue", () => {
  it("delivers items pushed before the consumer starts", async () => {
    const q = createAsyncPushQueue<number>();
    q.push(1);
    q.push(2);
    q.close();

    const items = await collect(q.drain());
    expect(items).toEqual([1, 2]);
  });

  it("delivers items pushed after the consumer is awaiting", async () => {
    const q = createAsyncPushQueue<string>();
    const consumed = collect(q.drain(), 2);

    q.push("a");
    q.push("b");
    q.close();

    expect(await consumed).toEqual(["a", "b"]);
  });

  it("hands a pending consumer the value immediately, no buffering", async () => {
    const q = createAsyncPushQueue<number>();
    const iter = q.drain()[Symbol.asyncIterator]();

    const next = iter.next();
    q.push(42);

    const result = await next;
    expect(result).toEqual({ value: 42, done: false });

    q.close();
    expect(await iter.next()).toEqual({ value: undefined, done: true });
  });

  it("close() while a consumer is awaiting completes the iterator", async () => {
    const q = createAsyncPushQueue<number>();
    const iter = q.drain()[Symbol.asyncIterator]();

    const next = iter.next();
    q.close();

    expect(await next).toEqual({ value: undefined, done: true });
  });

  it("buffered items drain before close is observed", async () => {
    const q = createAsyncPushQueue<string>();
    q.push("first");
    q.push("second");
    q.close();

    const items = await collect(q.drain());
    expect(items).toEqual(["first", "second"]);
  });

  it("close is idempotent", () => {
    const q = createAsyncPushQueue<number>();
    q.close();
    expect(() => q.close()).not.toThrow();
  });

  it("push after close raises", () => {
    const q = createAsyncPushQueue<number>();
    q.close();
    expect(() => q.push(1)).toThrow("push after close");
  });

  it("preserves push order across mixed buffered + pending paths", async () => {
    const q = createAsyncPushQueue<number>();
    const collected: number[] = [];

    q.push(1);
    q.push(2);

    const consumer = (async () => {
      for await (const v of q.drain()) {
        collected.push(v);
        if (collected.length === 4) {
          break;
        }
      }
    })();

    // microtask gap so consumer drains buffer
    await Promise.resolve();
    q.push(3);
    q.push(4);

    await consumer;
    expect(collected).toEqual([1, 2, 3, 4]);
  });
});
