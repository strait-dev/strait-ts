import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

type Captured = {
  url: string;
  method: string;
  headers: Record<string, string>;
};

const captureFetch = (
  response: () => Response
): {
  fetchImpl: FetchLike;
  captured: Captured;
} => {
  const captured: Captured = { url: "", method: "", headers: {} };
  const fetchImpl: FetchLike = (input, init) => {
    captured.url = String(input);
    captured.method = init?.method ?? "GET";
    captured.headers = (init?.headers ?? {}) as Record<string, string>;
    return Promise.resolve(response());
  };
  return { fetchImpl, captured };
};

describe("WorkersService — Promise surface", () => {
  test("list issues GET /v1/workers and decodes paged response", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, {
        items: [
          {
            id: "wkr_1",
            project_id: "proj_1",
            queues: ["default"],
            concurrency: 4,
          },
        ],
        next_cursor: "cursor_2",
      })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.workers.list();

    expect(captured.method).toBe("GET");
    expect(captured.url).toContain("/v1/workers");
    expect(result.items.length).toBe(1);
    expect(result.items[0]?.id).toBe("wkr_1");
    expect(result.next_cursor).toBe("cursor_2");
  });

  test("list forwards cursor/limit/queue/status as query params", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, { items: [] })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.workers.list({
      cursor: "abc",
      limit: 25,
      queue: "ingest",
      status: "online",
    });

    expect(captured.url).toContain("cursor=abc");
    expect(captured.url).toContain("limit=25");
    expect(captured.url).toContain("queue=ingest");
    expect(captured.url).toContain("status=online");
  });

  test("get issues GET /v1/workers/{id}", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, { id: "wkr_1", project_id: "proj_1" })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    const worker = await client.workers.get({ workerId: "wkr_1" });

    expect(captured.method).toBe("GET");
    expect(captured.url).toContain("/v1/workers/wkr_1");
    expect(worker.id).toBe("wkr_1");
  });

  test("disconnect issues DELETE /v1/workers/{id}", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, { id: "wkr_1", disconnected_at: "2026-01-01T00:00:00Z" })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.workers.disconnect({ workerId: "wkr_1" });

    expect(captured.method).toBe("DELETE");
    expect(captured.url).toContain("/v1/workers/wkr_1");
    expect(captured.url).not.toContain("/disconnect");
    expect(result.id).toBe("wkr_1");
    expect(result.disconnected_at).toBe("2026-01-01T00:00:00Z");
  });

  test("listTasks issues GET /v1/workers/{id}/tasks with cursor pagination", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, {
        items: [
          {
            id: "task_1",
            worker_id: "wkr_1",
            run_id: "run_1",
            job_slug: "sync",
          },
        ],
        next_cursor: "cur",
      })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.workers.listTasks({
      workerId: "wkr_1",
      cursor: "prev",
      limit: 10,
      status: "running",
    });

    expect(captured.method).toBe("GET");
    expect(captured.url).toContain("/v1/workers/wkr_1/tasks");
    expect(captured.url).toContain("cursor=prev");
    expect(captured.url).toContain("limit=10");
    expect(captured.url).toContain("status=running");
    expect(result.items[0]?.run_id).toBe("run_1");
    expect(result.next_cursor).toBe("cur");
  });

  test("encodes worker IDs that contain URL-special characters", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, { id: "wkr/with space" })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    await client.workers.get({ workerId: "wkr/with space" });

    expect(captured.url).toContain("/v1/workers/wkr%2Fwith%20space");
  });

  test("sends Bearer authorization header", async () => {
    const { fetchImpl, captured } = captureFetch(() =>
      json(200, { items: [] })
    );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "secret" },
      },
      { fetch: fetchImpl }
    );

    await client.workers.list();

    expect(captured.headers.Authorization).toBe("Bearer secret");
  });

  test("listAll auto-paginates across pages via the cursor", async () => {
    const pages = [
      json(200, { items: [{ id: "wkr_1" }], next_cursor: "c1" }),
      json(200, { items: [{ id: "wkr_2" }] }),
    ];
    let call = 0;
    const fetchImpl: FetchLike = () =>
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      Promise.resolve(pages[call++] ?? json(200, { items: [] }));

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl }
    );

    const ids: string[] = [];
    for await (const worker of client.workers.listAll()) {
      ids.push(worker.id);
    }

    expect(ids).toEqual(["wkr_1", "wkr_2"]);
    expect(call).toBe(2);
  });
});
