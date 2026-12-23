/**
 * The names of 0.7 at run time: each function that takes options refuses an old name with the new one, before it does
 * anything. The types refuse them in `type-tests/misuse`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { makeClient, makeHttpRunApi } from "../src/effect/index";
import {
  createClient,
  defineTool,
  JobId,
  RunId,
  register,
  StraitError,
  serve,
} from "../src/index";
import { RENAMED, renamedOption } from "../src/renamed";
import { ServeConfigError } from "../src/serve/index";
import { createWorker, WorkerError } from "../src/worker/index";

type Place = keyof typeof RENAMED;

/** The names in `retry: { attempts: 3 }`, each before a colon and a space. */
const OPTION_NAME = /(?<name>\w+): /gu;

/** `{ retry: { attempts: value } }` for `retry.attempts`. */
const withOption = (path: string, value: unknown): object =>
  Object.fromEntries([
    path.includes(".")
      ? [
          path.slice(0, path.indexOf(".")),
          withOption(path.slice(path.indexOf(".") + 1), value),
        ]
      : [path, value],
  ]);

const thrownBy = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
};

let requests = 0;
const client = createClient({
  apiKey: "sk_test_do_not_print_me",
  apiUrl: "https://api.example.com",
  fetch: () => {
    requests += 1;
    return Promise.resolve(Response.json({}));
  },
});
const Order = Schema.Struct({ orderId: Schema.String });
const access = { apiKey: "sk_test_do_not_print_me" };

interface Caller {
  readonly code: string;
  readonly error:
    | typeof StraitError
    | typeof ServeConfigError
    | typeof WorkerError;
  readonly name: string;
  readonly place: Exclude<Place, "connection" | "streams" | "triggerJob">;
  /** Calls the function with options the types refuse. */
  readonly run: (old: object) => unknown;
}

const CALLERS: readonly Caller[] = [
  {
    name: "createClient",
    place: "client",
    code: "strait.invalid_config",
    error: StraitError,
    run: (old) => createClient({ ...access, ...old }),
  },
  {
    name: "makeClient",
    place: "client",
    code: "strait.invalid_config",
    error: StraitError,
    run: (old) =>
      Effect.runPromise(
        makeClient({ ...access, ...old }).pipe(
          Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto])
        )
      ),
  },
  {
    name: "makeHttpRunApi",
    place: "runApi",
    code: "strait.invalid_config",
    error: StraitError,
    run: (old) =>
      Effect.runPromise(
        makeHttpRunApi({
          apiUrl: "https://api.example.com",
          runId: RunId("run_1"),
          runToken: "srt_1",
          ...old,
        }).pipe(
          Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto])
        )
      ),
  },
  {
    name: "waitForRun",
    place: "wait",
    code: "strait.invalid_input",
    error: StraitError,
    run: (old) => client.waitForRun(RunId("run_1"), old),
  },
  {
    name: "triggerAndWait",
    place: "wait",
    code: "strait.invalid_input",
    error: StraitError,
    run: (old) =>
      client.triggerAndWait(
        { path: { job_id: JobId("job_1") }, body: {} },
        old
      ),
  },
  {
    name: "serve",
    place: "serve",
    code: "strait.invalid_config",
    error: ServeConfigError,
    run: (old) => serve({ jobs: [], signingSecret: "whsec_1", ...old }),
  },
  {
    name: "createWorker",
    place: "worker",
    code: "worker_config_invalid",
    error: WorkerError,
    run: (old) =>
      createWorker({
        ...access,
        address: "localhost:1",
        jobs: [],
        logger: false,
        ...old,
      }).start(),
  },
  {
    name: "register",
    place: "workflow",
    code: "strait.invalid_config",
    error: StraitError,
    run: (old) =>
      register(client, {
        url: "https://app.example.com/api/strait",
        codeVersion: "v1",
        workflows: [{ slug: "checkout", ...old }],
      }),
  },
  {
    name: "defineTool",
    place: "tool",
    code: "strait.invalid_config",
    error: StraitError,
    run: (old) =>
      defineTool(
        { name: "find", input: Order, output: Order, ...old },
        (input) => input
      ),
  },
];

const CASES = CALLERS.flatMap((caller) =>
  Object.entries(RENAMED[caller.place]).map(
    ([old, now]) => [caller.name, old, now, caller] as const
  )
);

describe("an option by its name of 0.7", () => {
  test.each(CASES)("%s refuses %s: it is %s", async (_, old, now, caller) => {
    requests = 0;
    // A value of its own, which no message may repeat.
    const error = await thrownBy(() => caller.run(withOption(old, "s3cret")));
    expect(error).toBeInstanceOf(caller.error);
    expect(error).toMatchObject({ code: caller.code });
    const text = String((error as Error).message);
    expect(text).toContain(`has no option ${old} since 0.8: it is ${now} now`);
    expect(text).toContain(`Rename ${old} to ${now} and keep its value`);
    expect(text).not.toContain("s3cret");
    expect(requests).toBe(0);
  });

  test("counts when its value is undefined, and options that are no object pass", () => {
    expect(renamedOption("serve", { secret: undefined }, "serve()")?.old).toBe(
      "secret"
    );
    expect(renamedOption("client", { retry: null }, "The client")).toBe(
      undefined
    );
    expect(renamedOption("wait", undefined, "A wait")).toBe(undefined);
    expect(
      renamedOption("client", { retry: { maxRetries: 1 } }, "The client")
    ).toBe(undefined);
  });

  test("is in the table of docs/migrate-0.8.md, and every option of that table is refused here", () => {
    const guide = readFileSync(
      new URL("../docs/migrate-0.8.md", import.meta.url),
      "utf8"
    );
    const options = guide.slice(
      guide.indexOf("### Options"),
      guide.indexOf("### Fields")
    );
    // `retry: { attempts: 3 }` is `retry.attempts`.
    const pathOf = (cell = "") =>
      [...cell.matchAll(OPTION_NAME)]
        .map((found) => found.groups?.name)
        .join(".");
    const documented = options
      .split("\n")
      .filter((line) => line.startsWith("|") && line.includes(": "))
      .map((line) => line.split("|"))
      .map(([, , old, now]) => `${pathOf(old)} -> ${pathOf(now)}`)
      .filter((pair) => pair !== " -> ");
    const refused = Object.values(RENAMED).flatMap((names) =>
      Object.entries(names).map(([old, now]) => `${old} -> ${now}`)
    );
    expect(documented.toSorted()).toEqual(refused.toSorted());
  });
});

describe("a wrong duration names its option", () => {
  test.each([
    ["createClient", { timeout: "soon" }, "timeout"],
    ["createClient", { retry: { maxDelay: "soon" } }, "retry.maxDelay"],
    ["makeClient", { timeout: "soon" }, "timeout"],
    ["makeHttpRunApi", { timeout: "soon" }, "timeout"],
    ["waitForRun", { pollInterval: "soon" }, "pollInterval"],
    ["triggerAndWait", { timeout: "soon" }, "timeout"],
    ["createWorker", { heartbeatInterval: "soon" }, "heartbeatInterval"],
    ["createWorker", { drainTimeout: "soon" }, "drainTimeout"],
    [
      "createWorker",
      { reconnect: { initialDelay: "soon" } },
      "reconnect.initialDelay",
    ],
    ["createWorker", { reconnect: { maxDelay: "soon" } }, "reconnect.maxDelay"],
    ["register", { budget: "soon" }, "budget"],
    ["register", { callTimeout: "soon" }, "callTimeout"],
    ["register", { runTimeout: "soon" }, "runTimeout"],
  ])("%s with %j", async (name, options, option) => {
    requests = 0;
    const caller = CALLERS.find((each) => each.name === name);
    const error = await thrownBy(() => caller?.run(options));
    expect(error).toBeInstanceOf(caller?.error ?? Error);
    expect(String((error as Error).message)).toContain(
      `${option} is not a duration`
    );
    expect(requests).toBe(0);
  });

  test.each([
    [{ budget: "999ms" }, "from 1s to 1d"],
    [{ callTimeout: "25h" }, "from 1s to 1d"],
    [{ runTimeout: "31d" }, "from 1s to 30d"],
  ])("register refuses %j before a request", async (options, range) => {
    requests = 0;
    const caller = CALLERS.find((each) => each.name === "register");
    const error = await thrownBy(() => caller?.run(options));
    expect(String((error as Error).message)).toContain(range);
    expect(requests).toBe(0);
  });
});
