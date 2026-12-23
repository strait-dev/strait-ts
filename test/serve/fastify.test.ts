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
  await app.register(toFastifyPlugin({ jobs: [job], signingSecret: SECRET }), {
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

const MiB = 1024 * 1024;

for (const [given, sizes] of [
  [undefined, { 3: 200, 5: 413 }],
  // A smaller limit of the app does not stop the calls of Strait; a larger one stays, and serve() says its own.
  [MiB / 2, { 3: 200, 5: 413 }],
  [8 * MiB, { 3: 200, 5: 413, 9: 413 }],
] as const) {
  test(`Fastify: calls up to 4 MiB are read when the app has the bodyLimit ${given ?? "of Fastify"}`, async () => {
    const { job } = recordingJob("j", () => "ok");
    const limited = Fastify(given === undefined ? {} : { bodyLimit: given });
    await limited.register(
      toFastifyPlugin({ jobs: [job], signingSecret: SECRET, logger: false }),
      { prefix: "/api/strait" }
    );
    const base = await limited.listen({ port: 0, host: "127.0.0.1" });
    try {
      for (const [size, status] of Object.entries(sizes)) {
        // biome-ignore lint/performance/noAwaitInLoops: one large body at a time
        const request = await signedRequest({
          job: "j",
          body: JSON.stringify("x".repeat(Number(size) * MiB)),
        });
        const url = new URL(request.url);
        const response = await fetch(
          new Request(`${base}${url.pathname}${url.search}`, request)
        );
        expect(`${size} MiB: ${response.status}`).toBe(
          `${size} MiB: ${status}`
        );
        const body = await response.text();
        // Under the limit of the app, serve() itself refuses the call, with its code.
        if (status === 413) {
          expect(body.includes("strait.call_too_large")).toBe(
            Number(size) * MiB < (given ?? 0)
          );
        }
      }
    } finally {
      await limited.close();
    }
  });
}
