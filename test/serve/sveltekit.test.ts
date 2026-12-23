import { expect, test } from "bun:test";
import { toSvelteKitHandler } from "../../src/serve/sveltekit";
import {
  IDEMPOTENCY_KEY,
  recordingJob,
  SECRET,
  signedRequest,
} from "./harness";

test("SvelteKit: the POST handler runs a signed job call from the event's Request and refuses an unsigned one", async () => {
  const { job, calls } = recordingJob("j", () => ({ ok: true }));
  const POST = toSvelteKitHandler({ jobs: [job], signingSecret: SECRET });
  const response = await POST({ request: await signedRequest({ job: "j" }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(calls[0]?.ctx.idempotencyKey).toBe(IDEMPOTENCY_KEY);
  expect(
    (
      await POST({
        request: await signedRequest({ job: "j", signature: null }),
      })
    ).status
  ).toBe(401);
  expect(calls.length).toBe(1);
});
