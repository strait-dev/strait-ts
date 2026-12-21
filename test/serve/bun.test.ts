import { afterAll } from "bun:test";
import { serve as bunServe } from "bun";
import { serve } from "../../src/serve";
import { answerOf, hostSuite } from "./harness";

const servers: { stop: (force?: boolean) => unknown }[] = [];
afterAll(() => {
  for (const server of servers) {
    server.stop(true);
  }
});

// Bun: Bun.serve({ fetch: serve({ jobs }) }), called over real HTTP.
hostSuite("Bun", { call: "SDK-008", refused: "SDK-026" }, (jobs, secret) => {
  const server = bunServe({ port: 0, fetch: serve({ jobs, secret }) });
  servers.push(server);
  return async (request) => {
    const url = new URL(request.url);
    const sent = new Request(
      `http://localhost:${server.port}${url.pathname}${url.search}`,
      request
    );
    return answerOf(await fetch(sent));
  };
});
