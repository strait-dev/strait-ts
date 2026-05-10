import { describe, expect, expectTypeOf, test } from "bun:test";

import type { AnyServeJob, ServeJob } from "../src/serve";
import type { RunContext } from "../src/authoring/job";

describe("ServeJob — type inference", () => {
  test("hand-written ServeJob<P> infers payload and output", () => {
    type Payload = { sku: string };
    type Output = { ok: boolean };

    const job: ServeJob<Payload, Output> = {
      slug: "echo",
      run: (payload) => {
        expectTypeOf(payload).toEqualTypeOf<Payload>();
        return { ok: payload.sku.length > 0 };
      },
      onSuccess: ({ payload, output }) => {
        expectTypeOf(payload).toEqualTypeOf<Payload>();
        expectTypeOf(output).toEqualTypeOf<Output>();
      },
      onFailure: ({ payload, error }) => {
        expectTypeOf(payload).toEqualTypeOf<Payload>();
        expectTypeOf(error).toEqualTypeOf<unknown>();
      },
      onStart: ({ payload, ctx }) => {
        expectTypeOf(payload).toEqualTypeOf<Payload>();
        expectTypeOf(ctx).toEqualTypeOf<RunContext>();
      },
    };

    expect(job.slug).toBe("echo");
  });

  test("ServeJob without generics defaults payload/output to unknown", () => {
    const job: ServeJob = {
      slug: "untyped",
      run: (payload) => {
        expectTypeOf(payload).toEqualTypeOf<unknown>();
        return payload;
      },
    };

    expect(job.slug).toBe("untyped");
  });

  test("typed ServeJob<P> is assignable to AnyServeJob (collection variance)", () => {
    type Payload = { sku: string };
    const typed: ServeJob<Payload, { ok: boolean }> = {
      slug: "typed",
      run: (p) => ({ ok: p.sku !== "" }),
    };

    const collection: readonly AnyServeJob[] = [typed];
    expect(collection.length).toBe(1);
  });

  test("ServeJob<P> async run returns Promise<TOutput>", () => {
    type Out = { count: number };
    const job: ServeJob<{ n: number }, Out> = {
      slug: "async",
      run: async (payload) => {
        await Promise.resolve();
        const result = { count: payload.n + 1 };
        expectTypeOf(result).toEqualTypeOf<Out>();
        return result;
      },
    };
    expect(job.slug).toBe("async");
  });
});
