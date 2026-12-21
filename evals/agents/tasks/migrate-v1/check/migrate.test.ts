import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { jobCall, SECRET, startFakeRunApi } from "./shared/call";

let fetch: (request: Request) => Promise<Response> | Response;
const root = join(import.meta.dir, "..");

const runApi = startFakeRunApi();
const RUN_TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJydW4iOiJydW5fZXZhbCJ9.c2ln";

beforeAll(async () => {
  process.env.STRAIT_API_URL = runApi.url;
  process.env.STRAIT_SIGNING_SECRET = SECRET;
  process.env.NODE_ENV = "production";
  const server = (await import("../src/server")).default as { fetch: typeof fetch };
  fetch = server.fetch.bind(server);
});

test("summarize keeps its slug, input and output on 0.7", async () => {
  const response = await fetch(await jobCall("summarize", { text: "hello world" }, { runToken: RUN_TOKEN }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ summary: "hello" });
  // The heartbeat of 0.6 is kept, and reaches the run API with the run token.
  expect(runApi.calls.some((call) => call.includes("heartbeat"))).toBe(true);
});

test("tag-post keeps its slug, input and output on 0.7", async () => {
  const response = await fetch(await jobCall("tag-post", { postId: "p_1", tags: ["a", "b"] }, { runToken: RUN_TOKEN }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ postId: "p_1", count: 2 });
});

test("the server refuses an unsigned call", async () => {
  const response = await fetch(await jobCall("summarize", { text: "hello" }, { secret: null }));
  expect(response.status).toBe(401);
});

test("no 0.6 API is left", () => {
  const source = ["src/jobs.ts", "src/server.ts"].map((file) => readFileSync(join(root, file), "utf8")).join("\n");
  for (const gone of ["createServeHandler", "zodSchema", "projectId", "executionMode", "signingSecret"]) {
    expect(source).not.toContain(gone);
  }
});
