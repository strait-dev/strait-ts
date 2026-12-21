import { beforeAll, expect, test } from "bun:test";
import { jobCall, SECRET } from "./shared/call";

let POST: (request: Request) => Promise<Response>;

beforeAll(async () => {
  process.env.STRAIT_SIGNING_SECRET = SECRET;
  process.env.NODE_ENV = "production";
  POST = (await import("../app/api/strait/route")).POST as typeof POST;
});

test("the route's POST runs a signed call of resize-image", async () => {
  const response = await POST(await jobCall("resize-image", { url: "https://example.com/a.png", width: 640 }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ url: "https://example.com/a.png", width: 640 });
});

test("the route refuses a call signed with another secret", async () => {
  const response = await POST(
    await jobCall("resize-image", { url: "https://example.com/a.png", width: 640 }, { secret: "whsec_not_the_secret_0123456789abcdef" })
  );
  expect(response.status).toBe(401);
});

test("the job is exported with its slug", async () => {
  const { resizeImage } = await import("../src/jobs");
  expect((resizeImage as { slug: string }).slug).toBe("resize-image");
});
