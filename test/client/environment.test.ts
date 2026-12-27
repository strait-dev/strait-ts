/**
 * What a client reads when its options leave something out, in both flavors: `STRAIT_API_KEY` and `STRAIT_API_URL` by
 * the rule of the worker and `serve()`, nothing in a runtime without `process`, and never an API key in a browser.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { build } from "bun";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { isBrowser } from "../../src/client/browser";
import { resolveSettings } from "../../src/client/config";
import { clientLayer, StraitClient } from "../../src/client/layer";
import type { CreateClientOptions } from "../../src/client/promise";
import { createClient } from "../../src/client/promise";

const NAMES = [
  "STRAIT_ALLOW_HTTP",
  "STRAIT_API_KEY",
  "STRAIT_API_URL",
  "STRAIT_BASE_URL",
] as const;
type Env = Partial<Record<(typeof NAMES)[number], string>>;

const before = new Map(NAMES.map((name) => [name, process.env[name]]));
const setEnv = (env: Env) => {
  for (const name of NAMES) {
    const value = env[name];
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
};
beforeEach(() => setEnv({}));
afterEach(() => setEnv(Object.fromEntries(before)));

/** What one call of a client sent. */
const makeFetch = () => {
  const sent: { url: string; authorization: string | null }[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({
      url: request.url,
      authorization: request.headers.get("authorization"),
    });
    return Promise.resolve(Response.json({ data: [], has_more: false }));
  };
  return { fetch, sent };
};

type Send = (env: Env, options?: CreateClientOptions) => Promise<unknown>;

const FLAVORS: readonly (readonly [string, Send])[] = [
  [
    "Promise",
    async (env, options) => {
      setEnv(env);
      await (options === undefined
        ? createClient()
        : createClient(options)
      ).runs.list();
    },
  ],
  [
    "Effect",
    (env, options) => {
      const { fetch = globalThis.fetch, ...rest } = options ?? {};
      return Effect.runPromise(
        Effect.gen(function* () {
          const client = yield* StraitClient;
          return yield* client.runs.list();
        }).pipe(
          // @effect-diagnostics-next-line strictEffectProvide:off
          Effect.provide(
            Layer.provide(
              options === undefined ? clientLayer() : clientLayer(rest),
              FetchHttpClient.layer
            )
          ),
          Effect.provideService(
            FetchHttpClient.Fetch,
            fetch as typeof globalThis.fetch
          ),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnvRecord(env)
          )
        )
      );
    },
  ],
];

const KEY = "strait_key_of_the_environment";

for (const [flavor, send] of FLAVORS) {
  describe(`the environment of the ${flavor} client`, () => {
    const urlWith = async (env: Env, options: CreateClientOptions = {}) => {
      const { fetch, sent } = makeFetch();
      await send(env, { ...options, fetch });
      return sent[0];
    };

    test("reads the key, and the URL as the worker and serve() do", async () => {
      const old = { STRAIT_API_KEY: KEY, STRAIT_BASE_URL: "https://old.dev" };
      expect(await urlWith(old)).toEqual({
        url: "https://old.dev/v2/runs",
        authorization: `Bearer ${KEY}`,
      });
      const both = { ...old, STRAIT_API_URL: "https://new.dev/" };
      expect((await urlWith(both))?.url).toBe("https://new.dev/v2/runs");
      const blank = { ...old, STRAIT_API_URL: "  " };
      expect((await urlWith(blank))?.url).toBe("https://old.dev/v2/runs");
    });

    test("without a URL it sends the key nowhere, and says to set STRAIT_API_URL", async () => {
      for (const blank of [{}, { STRAIT_API_URL: "  ", STRAIT_BASE_URL: "" }]) {
        const { fetch, sent } = makeFetch();
        // biome-ignore lint/performance/noAwaitInLoops: one environment after the other
        const error = await Promise.resolve()
          .then(() => send({ STRAIT_API_KEY: KEY, ...blank }, { fetch }))
          .catch((thrown: unknown) => thrown);
        expect(error).toMatchObject({
          code: "strait.invalid_config",
          field: "apiUrl",
          message: expect.stringContaining("set STRAIT_API_URL"),
        });
        expect(JSON.stringify(error)).not.toContain(KEY);
        expect(sent).toEqual([]);
      }
    });

    test("an option wins over its variable", async () => {
      const env = { STRAIT_API_KEY: KEY, STRAIT_API_URL: "https://env.dev" };
      expect(
        await urlWith(env, { apiKey: "given", apiUrl: "https://given.dev" })
      ).toEqual({
        url: "https://given.dev/v2/runs",
        authorization: "Bearer given",
      });
    });

    test("without a key, the error names the option and the variable", async () => {
      for (const env of [{}, { STRAIT_API_KEY: " " }]) {
        // biome-ignore lint/performance/noAwaitInLoops: one environment after the other
        const error = await send(env).then(
          () => undefined,
          (thrown: unknown) => thrown
        );
        expect(error).toMatchObject({
          code: "strait.invalid_config",
          field: "apiKey",
        });
        expect(String(error)).toContain("apiKey option");
        expect(String(error)).toContain("STRAIT_API_KEY");
      }
    });

    test("a wrong URL of the environment is refused, with the name of the variable and without the key", async () => {
      const error = await send({
        STRAIT_API_KEY: KEY,
        STRAIT_API_URL: "http://api.example.com",
      }).then(
        () => undefined,
        (thrown: unknown) => thrown
      );
      expect(error).toMatchObject({
        code: "strait.invalid_config",
        field: "apiUrl",
      });
      expect(String(error)).toContain("STRAIT_API_URL");
      expect(String(error)).toContain("STRAIT_ALLOW_HTTP=true");
      expect(String(error)).toContain("allowHttp: true");
      expect(String(error)).not.toContain(KEY);
    });

    test("[allow-http] plain http to another host needs allowHttp or STRAIT_ALLOW_HTTP, and the option wins", async () => {
      const env = { STRAIT_API_KEY: KEY, STRAIT_API_URL: "http://strait:8080" };
      const url = "http://strait:8080/v2/runs";
      expect((await urlWith(env, { allowHttp: true }))?.url).toBe(url);
      for (const yes of ["true", " TRUE ", "1"]) {
        // biome-ignore lint/performance/noAwaitInLoops: one environment after the other
        const sent = await urlWith({ ...env, STRAIT_ALLOW_HTTP: yes });
        expect(sent?.url).toBe(url);
      }
      for (const [no, options] of [
        ["false", {}],
        ["0", {}],
        [" ", {}],
        ["yes please", {}],
        ["true", { allowHttp: false }],
      ] as const) {
        // biome-ignore lint/performance/noAwaitInLoops: one environment after the other
        const error = await send(
          { ...env, STRAIT_ALLOW_HTTP: no },
          options
        ).then(
          () => undefined,
          (thrown: unknown) => thrown
        );
        expect(error).toMatchObject({ field: "apiUrl" });
      }
    });
  });
}

/** Runs code with `createClient` where only the Web platform is, and gives what the code gives. */
const runWithoutProcess = async (
  code: string,
  globals: Readonly<Record<string, unknown>> = {}
): Promise<unknown> => {
  const dir = await mkdtemp(join(tmpdir(), "strait-no-process-"));
  try {
    const entry = join(dir, "entry.ts");
    const source = new URL("../../src/index.ts", import.meta.url).pathname;
    await writeFile(
      entry,
      `import { createClient } from ${JSON.stringify(source)};\nglobalThis.createClient = createClient;`
    );
    const built = await build({
      entrypoints: [entry],
      target: "browser",
      format: "iife",
    });
    const context = createContext({
      AbortController,
      AbortSignal,
      clearTimeout,
      crypto,
      Headers,
      ReadableStream,
      Request,
      Response,
      setTimeout,
      TextDecoder,
      TextEncoder,
      URL,
      URLSearchParams,
      ...globals,
    });
    // A script of `node:vm` is no module, so it has no `import.meta`.
    const script = (await built.outputs[0]?.text()) ?? "";
    runInContext(script.replaceAll("import.meta", "({})"), context);
    return await runInContext(
      `(async () => { try { return await (${code}); } catch (error) { return { code: error.code, field: error.field, message: error.message }; } })()`,
      context
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

describe("a runtime without process", () => {
  test("the options are enough, and a missing key is told as anywhere", async () => {
    expect(await runWithoutProcess("typeof process")).toBe("undefined");
    const { fetch, sent } = makeFetch();
    await runWithoutProcess(
      'createClient({ apiKey: "given", apiUrl: "https://given.dev", fetch }).runs.list()',
      { fetch }
    );
    expect(sent).toEqual([
      {
        url: "https://given.dev/v2/runs",
        authorization: "Bearer given",
      },
    ]);
    expect(await runWithoutProcess("createClient()")).toMatchObject({
      code: "strait.invalid_config",
      field: "apiKey",
      message: expect.stringContaining("STRAIT_API_KEY"),
    });
  });
});

test("an environment that cannot be read is a wrong configuration, and the options still work", async () => {
  const unreadable = ConfigProvider.make(() =>
    Effect.fail(new ConfigProvider.SourceError({ message: "no permission" }))
  );
  const settingsOf = (options: CreateClientOptions) =>
    Effect.runPromise(
      resolveSettings(options).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, unreadable)
      )
    );
  await expect(settingsOf({})).rejects.toMatchObject({
    code: "strait.invalid_config",
    field: "apiKey",
    message: expect.stringContaining("no permission"),
  });
  const given = { apiKey: "given", apiUrl: "https://given.dev" };
  expect((await settingsOf(given)).apiUrl).toBe("https://given.dev");
});

describe("a browser", () => {
  const document = {};

  test("refuses an API key, and does not repeat it", async () => {
    const error = await runWithoutProcess(
      'createClient({ apiKey: "strait_leaked", apiUrl: "https://app.dev/api" })',
      { document }
    );
    expect(error).toMatchObject({
      code: "strait.invalid_config",
      field: "apiKey",
      message: expect.stringContaining("a route of your server"),
    });
    expect(JSON.stringify(error)).not.toContain("strait_leaked");
  });

  test("needs the URL of a route, and reads no environment that a bundler put there", async () => {
    const error = await runWithoutProcess("createClient()", {
      document,
      process: { env: { STRAIT_API_KEY: KEY } },
    });
    expect(error).toMatchObject({
      code: "strait.invalid_config",
      field: "apiUrl",
    });
  });

  test("sends the headers of the page to the route, and no key", async () => {
    const { fetch, sent } = makeFetch();
    await runWithoutProcess(
      'createClient({ apiUrl: "https://app.dev/api", headers: { authorization: "Bearer session" }, fetch }).runs.list()',
      { document, fetch }
    );
    expect(sent).toEqual([
      { url: "https://app.dev/api/v2/runs", authorization: "Bearer session" },
    ]);
  });

  test("a test of a server with a simulated page is no browser", () => {
    expect(isBrowser({ document })).toBe(true);
    expect(isBrowser({ document, process: {} })).toBe(true);
    expect(
      isBrowser({ document, process: { versions: { node: "24.0.0" } } })
    ).toBe(false);
    expect(isBrowser({})).toBe(false);
  });

  test("a Web Worker of a page is a browser, and Cloudflare and Deno are not", () => {
    const scope = (userAgent: string) =>
      isBrowser({ WorkerGlobalScope: class {}, navigator: { userAgent } });
    expect(scope("Mozilla/5.0 (Macintosh) Chrome/143.0")).toBe(true);
    expect(scope("Cloudflare-Workers")).toBe(false);
    expect(scope("Deno/2.6.0")).toBe(false);
  });
});
