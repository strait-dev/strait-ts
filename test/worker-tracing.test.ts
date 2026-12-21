import { describe, expect, test } from "bun:test";

import type {
  Span,
  SpanAttributes,
  Tracer,
  WorkerTracingHooks,
} from "../src/worker/tracing";
import { withSpan } from "../src/worker/tracing";

type SpanRecord = {
  name: string;
  attributes: SpanAttributes;
  status?: { code: number; message?: string | undefined };
  exceptions: unknown[];
  ended: boolean;
};

const createFakeTracer = (): {
  tracer: Tracer;
  spans: SpanRecord[];
} => {
  const spans: SpanRecord[] = [];
  const tracer: Tracer = {
    startActiveSpan: ((
      name: string,
      arg2:
        | ((span: Span) => unknown)
        | { attributes?: SpanAttributes | undefined },
      arg3?: (span: Span) => unknown
    ) => {
      const opts = typeof arg2 === "function" ? {} : arg2;
      const fn = typeof arg2 === "function" ? arg2 : arg3;
      if (!fn) {
        throw new Error("fake tracer: missing span fn");
      }
      const record: SpanRecord = {
        name,
        attributes: { ...(opts.attributes ?? {}) },
        exceptions: [],
        ended: false,
      };
      spans.push(record);
      const span: Span = {
        setAttribute(key, value) {
          (record.attributes as Record<string, unknown>)[key] = value;
        },
        setAttributes(attrs) {
          Object.assign(record.attributes as Record<string, unknown>, attrs);
        },
        setStatus(status) {
          record.status = status;
        },
        recordException(exc) {
          record.exceptions.push(exc);
        },
        end() {
          record.ended = true;
        },
      };
      return fn(span);
    }) as Tracer["startActiveSpan"],
  };
  return { tracer, spans };
};

describe("withSpan", () => {
  test("no tracer → fn runs directly, no spans", async () => {
    const result = await withSpan(undefined, "noop", { foo: "bar" }, () => 42);
    expect(result).toBe(42);
  });

  test("with tracer → starts and ends a span on success", async () => {
    const { tracer, spans } = createFakeTracer();
    const hooks: WorkerTracingHooks = {
      tracer,
      attributes: { "service.name": "wkr" },
    };

    const result = await withSpan(
      hooks,
      "strait.worker.task",
      { "worker.run_id": "r1" },
      () => "ok"
    );

    expect(result).toBe("ok");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe("strait.worker.task");
    expect(spans[0]?.attributes).toMatchObject({
      "service.name": "wkr",
      "worker.run_id": "r1",
    });
    expect(spans[0]?.status?.code).toBe(1);
    expect(spans[0]?.ended).toBe(true);
    expect(spans[0]?.exceptions).toEqual([]);
  });

  test("records exception and rethrows on failure", async () => {
    const { tracer, spans } = createFakeTracer();
    const hooks: WorkerTracingHooks = { tracer };
    const boom = new Error("boom");

    await expect(
      withSpan(hooks, "strait.worker.task", { "worker.run_id": "r2" }, () => {
        throw boom;
      })
    ).rejects.toBe(boom);

    expect(spans).toHaveLength(1);
    expect(spans[0]?.exceptions).toEqual([{ name: "Error", message: "boom" }]);
    expect(spans[0]?.status?.code).toBe(2);
    expect(spans[0]?.status?.message).toBe("boom");
    expect(spans[0]?.ended).toBe(true);
  });

  test("merges hook-level attributes with per-call attributes", async () => {
    const { tracer, spans } = createFakeTracer();
    const hooks: WorkerTracingHooks = {
      tracer,
      attributes: { "service.name": "wkr", "worker.id": "w1" },
    };

    await withSpan(
      hooks,
      "strait.worker.stream",
      { "worker.id": "override" },
      () => undefined
    );

    expect(spans[0]?.attributes).toMatchObject({
      "service.name": "wkr",
      "worker.id": "override",
    });
  });
});
