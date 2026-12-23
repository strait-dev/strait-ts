import { afterAll } from "bun:test";
import { serve as bunServe } from "bun";
import type { ServeOptions } from "../../src/serve";
import { serve } from "../../src/serve";
import type { HostSend } from "./harness";
import { answerOf, hostSuite } from "./harness";
import { workflowHostSuite } from "./workflow-host";

const servers: { stop: (force?: boolean) => unknown }[] = [];
afterAll(() => {
  for (const server of servers) {
    server.stop(true);
  }
});

// Bun: Bun.serve({ fetch: serve({ jobs }) }), called over real HTTP.
const mount = (options: ServeOptions): HostSend => {
  const server = bunServe({ port: 0, fetch: serve(options) });
  servers.push(server);
  return async (request) => {
    const url = new URL(request.url);
    const sent = new Request(
      `http://localhost:${server.port}${url.pathname}${url.search}`,
      request
    );
    return answerOf(await fetch(sent));
  };
};

hostSuite("Bun", { call: "SDK-008", refused: "SDK-026" }, (jobs, secret) =>
  mount({ jobs, signingSecret: secret })
);
workflowHostSuite("Bun", "SDK-017", mount);
