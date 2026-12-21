import { afterAll, expect, test } from "bun:test";
import Fastify from "fastify";
import { toFastifyPlugin } from "../../src/serve/fastify";
import {
  answerOf,
  IDEMPOTENCY_KEY,
  recordingJob,
  SECRET,
  signedRequest,
} from "./harness";

const app = Fastify();
afterAll(() => app.close());

test("Fastify: the plugin reads the raw bytes inside its prefix while the app keeps its JSON parser", async () => {
  const { job, calls } = recordingJob("j", (input) => ({ got: input }));
  await app.register(toFastifyPlugin({ jobs: [job], secret: SECRET }), {
    prefix: "/api/strait",
  });
  app.post("/other", (incoming) => ({ parsed: incoming.body }));
  const base = await app.listen({ port: 0, host: "127.0.0.1" });

  const request = await signedRequest({
    job: "j",
    body: '{ "to":  "ada@example.com" }',
  });
  const url = new URL(request.url);
  const answer = await answerOf(
    await fetch(new Request(`${base}${url.pathname}${url.search}`, request))
  );
  expect(answer.status).toBe(200);
  expect(JSON.parse(answer.body)).toEqual({ got: { to: "ada@example.com" } });
  expect(calls[0]?.ctx.idempotencyKey).toBe(IDEMPOTENCY_KEY);

  const unsigned = await answerOf(
    await fetch(
      new Request(
        `${base}${url.pathname}${url.search}`,
        await signedRequest({ job: "j", signature: null })
      )
    )
  );
  expect(unsigned.status).toBe(401);

  const other = await fetch(`${base}/other`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"a":1}',
  });
  expect(await other.json()).toEqual({ parsed: { a: 1 } });
});
