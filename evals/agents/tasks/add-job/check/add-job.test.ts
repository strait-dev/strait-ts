import { beforeAll, expect, test } from "bun:test";
import { jobCall, SECRET, startFakeRunApi } from "./shared/call";

let fetch: (request: Request) => Promise<Response> | Response;

const runApi = startFakeRunApi();

beforeAll(async () => {
  process.env.STRAIT_API_URL = runApi.url;
  process.env.STRAIT_SIGNING_SECRET = SECRET;
  process.env.NODE_ENV = "production";
  const { default: server } = await import("../src/server");
  fetch = (request) => server.fetch(request);
});

test("the job is exported with its slug", async () => {
  const { sendWelcomeEmail } = await import("../src/jobs");
  expect(sendWelcomeEmail.slug).toBe("send-welcome-email");
});

test("a signed call runs the job and answers its output", async () => {
  const response = await fetch(await jobCall("send-welcome-email", { userId: "u_1", email: "ada@example.com" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sent: true, email: "ada@example.com" });
});

test("an email without @ is the declared error invalid_email, not retried", async () => {
  const response = await fetch(await jobCall("send-welcome-email", { userId: "u_1", email: "nope" }));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ type: "invalid_email", retry: false });
});

test("an input that does not match the schema never reaches the job", async () => {
  const response = await fetch(await jobCall("send-welcome-email", { userId: 1 }));
  expect(response.status).not.toBe(200);
});

test("an unsigned call is refused", async () => {
  const response = await fetch(
    await jobCall("send-welcome-email", { userId: "u_1", email: "ada@example.com" }, { secret: null })
  );
  expect(response.status).toBe(401);
});
