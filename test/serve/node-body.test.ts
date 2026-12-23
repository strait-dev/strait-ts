import { expect, test } from "bun:test";
import { serve } from "../../src/serve";
import { nodeRequest } from "../../src/serve/node-http";
import { SECRET } from "./harness";

const LIMIT = 4 * 1024 * 1024;

test("a body past the limit of a call is not kept, and serve() refuses it by its size", async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const chunks: AsyncIterable<Uint8Array> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (sent === 64) {
          return Promise.resolve({ done: true, value: undefined });
        }
        sent += 1;
        return Promise.resolve({ done: false, value: chunk });
      },
    }),
  };
  const request = await nodeRequest(
    Object.assign(chunks, { method: "POST", url: "/api/strait", headers: {} })
  );
  if (request === undefined) {
    throw new Error("the body is gone");
  }
  // All of it was taken from the connection, so that the answer can be sent.
  expect(sent).toBe(64);
  expect((await request.clone().arrayBuffer()).byteLength).toBeLessThanOrEqual(
    LIMIT + chunk.length
  );
  const response = await serve({ jobs: [], signingSecret: SECRET })(request);
  expect(response.status).toBe(413);
});
