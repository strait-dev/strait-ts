import { afterAll } from "bun:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { toExpressHandler } from "../../src/serve/express";
import { answerOf, hostSuite } from "./harness";

const closers: (() => void)[] = [];
afterAll(() => {
  for (const close of closers) {
    close();
  }
});

// Express: a real app on a real port, with the Strait route mounted before express.json().
hostSuite(
  "Express",
  { call: "SDK-007", refused: "SDK-025" },
  async (jobs, secret) => {
    const app = express();
    app.post("/api/strait", toExpressHandler({ jobs, secret }));
    app.use(express.json());
    const server = await new Promise<ReturnType<typeof app.listen>>(
      (resolve) => {
        const listening = app.listen(0, () => resolve(listening));
      }
    );
    closers.push(() => server.close());
    const { port } = server.address() as AddressInfo;
    return async (request) => {
      const url = new URL(request.url);
      return answerOf(
        await fetch(
          new Request(
            `http://localhost:${port}${url.pathname}${url.search}`,
            request
          )
        )
      );
    };
  }
);
