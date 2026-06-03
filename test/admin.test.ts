import { describe, expect, test } from "bun:test";

import { createAdminClient } from "../src/admin";
import type { FetchLike } from "../src/runtime";

type Captured = { method?: string; url?: string };

const captureFetch = (body: unknown) => {
  const captured: Captured = {};
  const fetchImpl: FetchLike = (url, init) => {
    captured.url = String(url);
    captured.method = init?.method;
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  };
  return { fetchImpl, captured };
};

const config = {
  baseUrl: "https://api.test.io",
  auth: { type: "apiKey", token: "tok" },
} as const;

describe("createAdminClient — DLQ", () => {
  test("list issues GET /v1/admin/dlq with query filters", async () => {
    const { fetchImpl, captured } = captureFetch({
      data: [{ run_id: "r1" }],
      has_more: false,
    });
    const admin = createAdminClient(config, { fetch: fetchImpl });

    const res = await admin.dlq.list({ masked: true, limit: 10 });

    expect(captured.method).toBe("GET");
    expect(captured.url).toContain("/v1/admin/dlq");
    expect(captured.url).toContain("masked=true");
    expect(captured.url).toContain("limit=10");
    expect(res.data?.length).toBe(1);
  });

  test("replay issues POST /v1/admin/dlq/{id}/replay", async () => {
    const { fetchImpl, captured } = captureFetch({
      id: "run_1",
      status: "queued",
    });
    const admin = createAdminClient(config, { fetch: fetchImpl });

    const res = await admin.dlq.replay({ runId: "run_1" });

    expect(captured.method).toBe("POST");
    expect(captured.url).toContain("/v1/admin/dlq/run_1/replay");
    expect(res.id).toBe("run_1");
  });

  test("purge + unmask issue acknowledgements", async () => {
    const { fetchImpl, captured } = captureFetch({ ok: true, run_id: "run_1" });
    const admin = createAdminClient(config, { fetch: fetchImpl });

    const purge = await admin.dlq.purge({ runId: "run_1" });
    expect(purge.ok).toBe(true);
    expect(captured.url).toContain("/v1/admin/dlq/run_1/purge");

    await admin.dlq.unmask({ runId: "run_1" });
    expect(captured.url).toContain("/v1/admin/dlq/run_1/unmask");
  });
});

describe("createAdminClient — outbox", () => {
  test("list + get + retry hit the outbox paths", async () => {
    const { fetchImpl, captured } = captureFetch({
      ok: true,
      outbox_id: "ob_1",
      retry_outbox_id: "ob_2",
    });
    const admin = createAdminClient(config, { fetch: fetchImpl });

    await admin.outbox.list({ limit: 5 });
    expect(captured.method).toBe("GET");
    expect(captured.url).toContain("/v1/admin/outbox");

    await admin.outbox.get({ outboxId: "ob_1" });
    expect(captured.url).toContain("/v1/admin/outbox/ob_1");

    const retry = await admin.outbox.retry({ outboxId: "ob_1" });
    expect(captured.method).toBe("POST");
    expect(captured.url).toContain("/v1/admin/outbox/ob_1/retry");
    expect(retry.retry_outbox_id).toBe("ob_2");
  });
});
