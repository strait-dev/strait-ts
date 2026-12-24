import { beforeAll, expect, test } from "bun:test";
import { jobCall, SECRET, startFakeRunApi } from "./shared/call";

type Env = { readonly STRAIT_SIGNING_SECRET: string; readonly STRAIT_API_URL: string };
type Context = { readonly waitUntil: (work: Promise<unknown>) => void; readonly passThroughOnException: () => void };
let worker: { readonly fetch: (request: Request, env: Env, ctx: Context) => Promise<Response> | Response };
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };

const runApi = startFakeRunApi();

beforeAll(async () => {
  process.env.STRAIT_API_URL = runApi.url;
  // The secret must come from the Worker's binding, never from process.env.
  delete process.env.STRAIT_SIGNING_SECRET;
  process.env.NODE_ENV = "production";
  worker = (await import("../src/index")).default;
});

test("the Worker runs a signed call with the secret of its binding", async () => {
  const response = await worker.fetch(await jobCall("sync-contact", { contactId: "c_1" }), { STRAIT_SIGNING_SECRET: SECRET, STRAIT_API_URL: runApi.url }, ctx);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ synced: "c_1" });
});

test("the Worker refuses an unsigned call", async () => {
  const response = await worker.fetch(
    await jobCall("sync-contact", { contactId: "c_1" }, { secret: null }),
    { STRAIT_SIGNING_SECRET: SECRET, STRAIT_API_URL: runApi.url },
    ctx
  );
  expect(response.status).toBe(401);
});

test("the job is exported with its slug", async () => {
  const { syncContact } = await import("../src/jobs");
  expect(syncContact.slug).toBe("sync-contact");
});
