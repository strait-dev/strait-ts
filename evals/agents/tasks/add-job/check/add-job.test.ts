import { beforeAll, expect, test } from "bun:test";
import { jobCall, SECRET } from "./shared/call";

let fetch: (request: Request) => Promise<Response> | Response;

beforeAll(async () => {
  process.env.STRAIT_SIGNING_SECRET = SECRET;
  process.env.NODE_ENV = "production";
  const server = (await import("../src/server")).default as { fetch: typeof fetch };
  fetch = server.fetch.bind(server);
});

test("the job is exported with its slug", async () => {
  const { sendWelcomeEmail } = await import("../src/jobs");
  expect((sendWelcomeEmail as { slug: string }).slug).toBe("send-welcome-email");
});

test("a signed call runs the job and answers its output", async () => {
  const response = await fetch(await jobCall("send-welcome-email", { userId: "u_1", email: "ada@example.com" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sent: true, email: "ada@example.com" });
});

test("an email without @ is the declared error invalid_email, not retried", async () => {
  const response = await fetch(await jobCall("send-welcome-email", { userId: "u_1", email: "nope" }));
  expect(response.status).toBe(422);
  const body = (await response.json()) as { type: string; retry?: boolean };
  expect(body.type).toBe("invalid_email");
  expect(body.retry).toBe(false);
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
