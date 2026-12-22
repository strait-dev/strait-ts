/**
 * The three clients of the values of a run: of `serve()`, of the worker and of a workflow call. Each stores a value
 * and reads it back over real HTTP, checks its size and hash, and tells apart why it could not.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { create } from "@bufbuild/protobuf";
import { Context, Effect, Redacted } from "effect";
import { Digest } from "effect/crypto";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";
import { readValue, uploadValue } from "../src/serve/values";
import { ValueRefSchema } from "../src/worker/_generated/worker/v1/worker_pb";
import { httpWorkerValues, WorkerValues } from "../src/worker/values";
import { httpRunLink } from "../src/workflow/adapters/http-link";
import { RunLink } from "../src/workflow/ports/run-link";
import { ValueStore } from "../src/workflow/ports/value-store";
import { rejection } from "./client/flavors";
import type { Answer, ContractApi, Handler } from "./support/contract-api";
import { answer, drop, failure, raw, withApi } from "./support/contract-api";

/** What a client says when the answer to an upload is not a reference, or not JSON at all. */
const NO_REFERENCE = /reference|Decode error/u;
const PROTOCOL = /^\d+\.\d+$/u;
const MOST = 10_485_760;
const RUN = "run_1/2";
const KEY = "0123456789abcdef0123456789abcdef";
const TOKEN = "srt_token";

interface Ref {
  readonly key: string;
  readonly sha256: string;
  readonly size: number;
}

/** One client of the values, over the same operations. */
interface ValueClient {
  readonly name: string;
  readonly read: (url: string, ref: Ref) => Promise<Uint8Array>;
  readonly write: (url: string, bytes: Uint8Array) => Promise<Ref>;
}

const provided = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient | Digest.Digest>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(Effect.provide([FetchHttpClient.layer, Digest.layerWebCrypto]))
  );

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

const workerRun = { runId: RUN, runToken: Redacted.make(TOKEN) };
const onWorker = <A, E>(
  url: string,
  use: (values: WorkerValues["Service"]) => Effect.Effect<A, E>
) =>
  provided(
    Effect.gen(function* () {
      return yield* use(yield* WorkerValues);
    }).pipe(
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(httpWorkerValues(url))
    )
  );

const inWorkflow = <A, E>(
  url: string,
  use: (ports: Context.Context<RunLink | ValueStore>) => Effect.Effect<A, E>
) =>
  provided(
    httpRunLink({ api: url, runId: RUN, token: Redacted.make(TOKEN) }).pipe(
      Effect.flatMap(use)
    )
  );

const CLIENTS: readonly ValueClient[] = [
  {
    name: "serve",
    read: (apiUrl, ref) =>
      provided(readValue({ apiUrl, runId: RUN, runToken: TOKEN }, ref)),
    write: (apiUrl, bytes) =>
      provided(uploadValue({ apiUrl, runId: RUN, runToken: TOKEN }, bytes)),
  },
  {
    name: "worker",
    read: (url, ref) =>
      onWorker(url, (values) =>
        values.read(
          workerRun,
          create(ValueRefSchema, {
            uri: ref.key,
            sizeBytes: BigInt(ref.size),
            sha256: Uint8Array.from(Buffer.from(ref.sha256, "hex")),
          })
        )
      ),
    write: (url, bytes) =>
      onWorker(url, (values) =>
        values.write(workerRun, bytes).pipe(
          Effect.map((ref) => ({
            key: ref.uri,
            size: Number(ref.sizeBytes),
            sha256: hex(ref.sha256),
          }))
        )
      ),
  },
  {
    name: "workflow",
    read: (url, ref) =>
      inWorkflow(url, (ports) => Context.get(ports, ValueStore).download(ref)),
    write: (url, bytes) =>
      inWorkflow(url, (ports) => Context.get(ports, ValueStore).upload(bytes)),
  },
];

const refOf = (bytes: Uint8Array, key = "values/run_1/v 1"): Ref => ({
  key,
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

/** Bytes that are not UTF-8, so a client that read text would change them. */
const BYTES = Uint8Array.from([0, 255, 254, 10, 13, 128]);

/** The bytes of a value. The contract describes this body as JSON text, so it is sent raw. */
const bytesAnswer = (bytes: Uint8Array): Answer =>
  ({
    ...raw(200, "", { "content-type": "application/octet-stream" }),
    body: bytes,
  }) as unknown as Answer;

const upload = (given: Handler) => ({ "sdk-upload-value": given });
const download = (given: Handler) => ({ "sdk-read-value": given });

const errorText = async (promise: Promise<unknown>): Promise<string> => {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(Error);
  return JSON.stringify(error) + String((error as unknown as Error).message);
};

for (const client of CLIENTS) {
  describe(`the values of a run, from ${client.name}`, () => {
    test("stores the bytes under the run with their hash and the token of the call", async () => {
      const ref = refOf(BYTES);
      await withApi(
        upload(() => answer(201, ref)),
        async (api: ContractApi) => {
          // A slash at the end of the address must not double.
          expect(await client.write(`${api.url}/`, BYTES)).toEqual(ref);
          const [seen] = api.of("sdk-upload-value");
          expect(seen?.path).toEqual({ run_id: RUN });
          expect(seen?.bytes).toEqual(BYTES);
          expect(seen?.headers).toMatchObject({
            authorization: `Bearer ${TOKEN}`,
            "content-type": "application/octet-stream",
            "strait-value-sha256": ref.sha256,
          });
        }
      );
    });

    test("reads the bytes back by the last part of the key", async () => {
      await withApi(
        download(() => bytesAnswer(BYTES)),
        async (api) => {
          expect(await client.read(api.url, refOf(BYTES))).toEqual(BYTES);
          const [seen] = api.of("sdk-read-value");
          expect(seen?.path).toEqual({ run_id: RUN, value_id: "v 1" });
          expect(seen?.headers.authorization).toBe(`Bearer ${TOKEN}`);
        }
      );
    });

    test("a key whose last part cannot go into a path is refused before anything is sent", async () => {
      await withApi({}, async (api) => {
        for (const key of ["values/run_1/..", ".", "values/run_1/"]) {
          // biome-ignore lint/performance/noAwaitInLoops: one read after the other
          const text = await errorText(client.read(api.url, refOf(BYTES, key)));
          expect(text).toContain("strait.invalid_input");
          expect(text).toContain("path.value_id");
        }
        expect(api.seen).toEqual([]);
      });
    });

    test("an upload whose answer is no reference fails", async () => {
      for (const body of ["not json", '{"key":"values/v1"}']) {
        // biome-ignore lint/performance/noAwaitInLoops: one API after the other
        await withApi(
          upload(() => raw(201, body, { "content-type": "application/json" })),
          async (api) => {
            expect(await errorText(client.write(api.url, BYTES))).toMatch(
              NO_REFERENCE
            );
          }
        );
      }
    });

    test("a refusal and a lost connection are failures, never an empty value", async () => {
      await withApi(
        {
          ...upload((_call, count) =>
            count === 0 ? failure(503, "service_unavailable") : drop
          ),
          ...download((_call, count) =>
            count === 0 ? failure(404, "not_found") : drop
          ),
        },
        async (api) => {
          expect(await errorText(client.write(api.url, BYTES))).toContain(
            "503"
          );
          expect(await errorText(client.read(api.url, refOf(BYTES)))).toContain(
            "404"
          );
          await errorText(client.write(api.url, BYTES));
          await errorText(client.read(api.url, refOf(BYTES)));
        }
      );
    });
  });
}

describe("a value that is not the one of its reference", () => {
  // The core of a workflow checks this itself, over any link: test/workflow/replay.test.ts.
  for (const client of CLIENTS.slice(0, 2)) {
    test(`${client.name}: other bytes, or fewer, are refused`, async () => {
      const other = BYTES.slice().reverse();
      await withApi(
        download((_call, count) =>
          bytesAnswer(count === 0 ? other : BYTES.slice(1))
        ),
        async (api) => {
          for (const _ of [other, "fewer"]) {
            // biome-ignore lint/performance/noAwaitInLoops: the answers come in this order
            const text = await errorText(client.read(api.url, refOf(BYTES)));
            expect(text).toContain("strait.value_unavailable");
            expect(text).toContain("size and");
          }
        }
      );
    });
  }
});

describe("a value over 10 MiB", () => {
  for (const client of CLIENTS.slice(0, 2)) {
    test(`${client.name}: is refused before it is sent`, async () => {
      await withApi({}, async (api) => {
        const text = await errorText(
          client.write(api.url, new Uint8Array(MOST + 1))
        );
        expect(text).toContain("strait.value_too_large");
        expect(api.seen).toEqual([]);
      });
    });
  }
});

describe("why an upload of the worker was refused", () => {
  const cases = [
    [413, "payload_too_large", "strait.value_too_large"],
    [409, "limit_exceeded", "strait.value_limit"],
    [429, "rate_limited", "strait.value_limit"],
    [500, "internal_error", "strait.value_unavailable"],
  ] as const;
  for (const [status, code, type] of cases) {
    test(`HTTP ${status} is ${type}`, async () => {
      await withApi(
        upload(() => failure(status, code)),
        async (api) => {
          const error = await rejection(
            (CLIENTS[1] as ValueClient).write(api.url, BYTES)
          );
          expect(error).toMatchObject({ type });
        }
      );
    });
  }
});

test("serve: a call without a run token says that only Strait's calls carry one, and asks nothing", async () => {
  await withApi({}, async (api) => {
    for (const runToken of [undefined, ""]) {
      const access = { apiUrl: api.url, runId: RUN, runToken };
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      const read = await errorText(provided(readValue(access, refOf(BYTES))));
      const write = await errorText(provided(uploadValue(access, BYTES)));
      expect(read).toContain("X-Run-Token");
      expect(write).toContain("X-Run-Token");
    }
    expect(api.seen).toEqual([]);
  });
});

describe("the journal of a run, over HTTP", () => {
  const link = <A, E>(
    url: string,
    use: (link: RunLink["Service"]) => Effect.Effect<A, E>
  ) => inWorkflow(url, (ports) => use(Context.get(ports, RunLink)));
  const row = { name: "a", type: "run", state: "completed", result: 1 };

  test("reads the page after a key or a number, and gives its rows", async () => {
    await withApi(
      {
        "sdk-read-workflow-steps": () =>
          answer(200, { steps: [row], next: KEY, seen: 3 }),
      },
      async (api) => {
        const page = await link(api.url, (l) => l.steps({ after: "k/1" }));
        expect(page).toEqual({ steps: [row], next: KEY, seen: 3 } as never);
        await link(api.url, (l) => l.steps({ seen: 0 }));
        await link(api.url, (l) => l.steps({}));
        expect(
          api.of("sdk-read-workflow-steps").map((seen) => seen.query)
        ).toEqual([{ after: "k/1" }, { seen: "0" }, {}]);
      }
    );
  });

  test("a page that is refused, or is no page, fails with the status", async () => {
    await withApi(
      {
        "sdk-read-workflow-steps": (_call, count) =>
          count === 0
            ? failure(404, "not_found")
            : answer(200, { steps: [{ name: 1 }] }),
      },
      async (api) => {
        expect(
          await rejection(link(api.url, (l) => l.steps({})))
        ).toMatchObject({ _tag: "LinkError", status: 404 });
        expect(await errorText(link(api.url, (l) => l.steps({})))).toContain(
          "not a page of the protocol"
        );
      }
    );
  });

  test("a save gives the status and the body as they came, a refusal too", async () => {
    const body = '{"steps":[{"name":"a","type":"run","state":"completed"}]}';
    await withApi(
      {
        "sdk-save-workflow-steps": (_call, count) =>
          count === 0 ? failure(409, "claim_lost") : drop,
      },
      async (api) => {
        const given = await link(api.url, (l) => l.save(body));
        expect(given.status).toBe(409);
        expect(JSON.parse(given.body)).toMatchObject({
          error: { code: "claim_lost" },
        });
        const [seen] = api.of("sdk-save-workflow-steps");
        expect(new TextDecoder().decode(seen?.bytes)).toBe(body);
        expect(seen?.headers["strait-protocol"]).toMatch(PROTOCOL);
        expect(await errorText(link(api.url, (l) => l.save(body)))).toContain(
          "could not be reached"
        );
      }
    );
  });
});

test("a run id that is only dots is refused before anything is sent, by every client of the run API", async () => {
  await withApi({}, async (api) => {
    const token = Redacted.make(TOKEN);
    const run = { apiUrl: api.url, runId: "..", runToken: TOKEN };
    const inRun = httpRunLink({ api: api.url, runId: "..", token });
    const calls: readonly Promise<unknown>[] = [
      provided(readValue(run, refOf(BYTES))),
      provided(uploadValue(run, BYTES)),
      onWorker(api.url, (values) =>
        values.write({ runId: "..", runToken: token }, BYTES)
      ),
      provided(
        Effect.flatMap(inRun, (ports) =>
          Context.get(ports, ValueStore).upload(BYTES)
        )
      ),
      provided(
        Effect.flatMap(inRun, (ports) => Context.get(ports, RunLink).save("{}"))
      ),
      provided(
        Effect.flatMap(inRun, (ports) => Context.get(ports, RunLink).steps({}))
      ),
    ];
    for (const text of await Promise.all(calls.map(errorText))) {
      expect(text).toContain("strait.invalid_input");
      expect(text).toContain("path.run_id");
    }
    expect(api.seen).toEqual([]);
  });
});
