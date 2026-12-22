/**
 * Bugs of the REST client that are not fixed yet, over real HTTP. See `test/support/known-failure.ts`.
 */

import { describe, expect } from "bun:test";
import { inspect, sleep } from "bun";
import { RunId } from "../../src/client/ids";
import type { StraitClient } from "../../src/client/promise";
import { createClient } from "../../src/client/promise";
import { FLAVORS, rejection } from "../client/flavors";
import {
  event,
  hang,
  raw,
  run,
  stream,
  withApi,
} from "../support/contract-api";
import { knownFailure } from "../support/known-failure";

const RUN_ID = RunId("run_1");
const RUN = { path: { run_id: RUN_ID } };

/** What following a run gave: its statuses, and the code of the error that ended it. */
const follow = async (messages: ReturnType<StraitClient["subscribe"]>) => {
  const statuses: (string | undefined)[] = [];
  try {
    for await (const message of messages) {
      statuses.push(message.status);
    }
  } catch (error) {
    return { statuses, error: (error as { readonly code: string }).code };
  }
  return { statuses, error: undefined };
};

const status = (value: string) =>
  event({ type: "status_change", status: value });

for (const [flavor, make] of FLAVORS) {
  describe(`the ${flavor} client`, () => {
    knownFailure(
      "subscribe-drop",
      `subscribe goes on after the connection dropped once (${flavor})`,
      {
        observe: () =>
          withApi(
            {
              "stream-run": (_, count) =>
                stream(async ({ write, drop: cut, end }) => {
                  await write(status(count === 0 ? "running" : "completed"));
                  await sleep(20);
                  (count === 0 ? cut : end)();
                }),
              "get-run": (_, count) =>
                run(count === 0 ? "running" : "completed"),
            },
            async (api) => {
              const seen = await follow(
                make({ baseUrl: api.url }).subscribe(RUN_ID)
              );
              return { ...seen, opened: api.of("stream-run").length };
            }
          ),
        today: (seen) =>
          expect(seen).toEqual({
            statuses: ["running"],
            error: "strait.transport",
            opened: 1,
          }),
        wanted: (seen) =>
          expect(seen).toEqual({
            statuses: ["running", "completed"],
            error: undefined,
            opened: 2,
          }),
      }
    );

    knownFailure(
      "subscribe-no-pause",
      `subscribe waits before it opens again a stream that closed early (${flavor})`,
      {
        observe: () =>
          withApi(
            {
              "stream-run": () => stream(({ end }) => end()),
              "get-run": () => run("running"),
            },
            async (api) => {
              const messages = make({ baseUrl: api.url })
                .subscribe(RUN_ID)
                [Symbol.asyncIterator]();
              const next = messages.next().catch(() => undefined);
              await sleep(400);
              const opened = api.of("stream-run").length;
              await messages.return?.();
              await next;
              return opened;
            }
          ),
        today: (opened) => expect(opened).toBeGreaterThan(20),
        // Any pause that grows from 50 ms or more opens fewer.
        wanted: (opened) => expect(opened).toBeLessThanOrEqual(5),
      }
    );

    knownFailure(
      "client-body-timeout",
      `a call whose body stalls ends with strait.timeout (${flavor})`,
      {
        observe: () =>
          withApi({ "get-run": () => hang(true) }, (api) => {
            const call = make({
              baseUrl: api.url,
              timeoutMs: 50,
              retry: { attempts: 0 },
            }).runs.get(RUN);
            return Promise.race([
              rejection(call).then((error) => error.code),
              sleep(600).then(() => "still waiting"),
            ]);
          }),
        today: (seen) => expect(seen).toBe("still waiting"),
        wanted: (seen) => expect(seen).toBe("strait.timeout"),
      }
    );
  });
}

const ACCESS = { baseUrl: "http://127.0.0.1:1", apiKey: "k" };

knownFailure(
  "client-error-cause",
  "an error of the network says why, such as a refused connection",
  {
    observe: async () => {
      const refused = Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      });
      const client = createClient({
        ...ACCESS,
        fetch: () => Promise.reject(refused),
        retry: { attempts: 0 },
      });
      const error = await rejection(client.runs.get(RUN));
      return { error, text: inspect(error) };
    },
    today: ({ error, text }) => {
      expect(error.code).toBe("strait.transport");
      expect(text).not.toContain("ECONNREFUSED");
    },
    wanted: ({ text }) => expect(text).toContain("ECONNREFUSED"),
  }
);

knownFailure(
  "stream-error-cause",
  "an error of a stream says why it could not be opened",
  {
    observe: async () => {
      const client = createClient({
        ...ACCESS,
        fetch: () => Promise.reject(new Error("connect ECONNREFUSED")),
        retry: { attempts: 0 },
      });
      const messages = client.subscribe(RUN_ID)[Symbol.asyncIterator]();
      // A client that connects again never gives up on its own: the first answer it gives is enough.
      const error = await Promise.race([
        rejection(messages.next()),
        sleep(500).then(() => undefined),
      ]);
      return inspect(error);
    },
    today: (text) => {
      expect(text).toContain("could not be opened: TransportError");
      expect(text).not.toContain("ECONNREFUSED");
    },
    wanted: (text) => expect(text).toContain("ECONNREFUSED"),
  }
);

knownFailure(
  "client-download-bytes",
  "a downloaded payload is the bytes of the file, as the contract describes the route",
  {
    observe: () =>
      withApi(
        { "download-run-payload": () => raw(200, '{"order":1}') },
        (api) =>
          createClient({ ...ACCESS, baseUrl: api.url })
            .runs.downloadPayload(RUN)
            .then(
              () => ({ code: undefined }),
              (error: { readonly code: string }) => ({ code: error.code })
            )
      ),
    today: (seen) => expect(seen.code).toBe("strait.decode"),
    wanted: (seen) => expect(seen.code).toBeUndefined(),
  }
);
