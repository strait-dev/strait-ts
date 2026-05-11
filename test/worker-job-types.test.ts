import { describe, expect, expectTypeOf, test } from "bun:test";

import type { AnyWorkerJob, WorkerJob } from "../src/worker";
import type { RunContext } from "../src/authoring/job";

describe("WorkerJob — type inference", () => {
  test("hand-written WorkerJob<P> infers payload and output", () => {
    type Payload = { invoiceId: string };
    type Output = { charged: number };

    const job: WorkerJob<Payload, Output> = {
      slug: "charge",
      run: (payload, ctx) => {
        expectTypeOf(payload).toEqualTypeOf<Payload>();
        expectTypeOf(ctx).toEqualTypeOf<RunContext>();
        return { charged: 100 };
      },
    };

    expect(job.slug).toBe("charge");
  });

  test("WorkerJob without generics defaults payload to unknown", () => {
    const job: WorkerJob = {
      slug: "untyped",
      run: (payload) => {
        expectTypeOf(payload).toEqualTypeOf<unknown>();
        return payload;
      },
    };

    expect(job.slug).toBe("untyped");
  });

  test("typed WorkerJob<P> is assignable to AnyWorkerJob (collection variance)", () => {
    const job: WorkerJob<{ n: number }, { doubled: number }> = {
      slug: "double",
      run: (p) => ({ doubled: p.n * 2 }),
    };

    const collection: readonly AnyWorkerJob[] = [job];
    expect(collection.length).toBe(1);
  });
});
