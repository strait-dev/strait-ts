/**
 * Gate C9: `@strait/react` in a real Chromium, the way its docs say to use it. The page starts a job and follows its
 * run and its text stream through a small proxy that adds the API key. The test proves that the hooks work in a
 * browser, and that the key is in no request of the browser, no answer to it, and no file it loaded.
 *
 * It uses the Chrome of the machine, the Chromium of Playwright, or the one at `STRAIT_BROWSER_PATH`. Without one the
 * test is skipped, unless `STRAIT_BROWSER_REQUIRED=1`, which CI sets so a missing browser fails.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { build, serve } from "bun";
import type { Browser, Page, Request as PageRequest } from "playwright-core";
import { chromium } from "playwright-core";

const API_KEY = "strait_live_browser_6f1d0c9be2a84735";
const SESSION = "session_of_the_user";
const PAGE = new URL(
  "../../packages/react/test/browser/page.tsx",
  import.meta.url
).pathname;
const TIMEOUT_MS = 30_000;

const CHOSEN = process.env.STRAIT_BROWSER_PATH;
const CHROMES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  chromium.executablePath(),
];
// A path that was chosen is the only one tried.
const executablePath = (CHOSEN ? [CHOSEN] : CHROMES).find((path) =>
  existsSync(path)
);
const REQUIRED = process.env.STRAIT_BROWSER_REQUIRED === "1";
const HINT =
  "no Chromium found: install Chrome, run `bunx playwright-core install chromium`, or set STRAIT_BROWSER_PATH";

/** A server-sent event stream that the test writes to, message by message. */
const makeEvents = () => {
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  return {
    readable,
    send: (data: unknown) =>
      writer.write(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)),
    end: () => writer.close(),
  };
};

/** Strait's API for one run. It takes only the API key, and keeps the path of each call. */
const makeStrait = () => {
  const paths: string[] = [];
  const triggered: unknown[] = [];
  let status = "queued";
  // The page follows the run twice: the hook of the trigger and the hook of the status.
  const runStreams: ReturnType<typeof makeEvents>[] = [];
  const text = makeEvents();
  const server = serve({
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      paths.push(`${request.method} ${pathname}`);
      if (request.headers.get("authorization") !== `Bearer ${API_KEY}`) {
        return Response.json(
          { error: { code: "unauthorized", message: "no such key" } },
          { status: 401 }
        );
      }
      const events = { headers: { "content-type": "text/event-stream" } };
      switch (`${request.method} ${pathname}`) {
        case "POST /v2/jobs/job_1/trigger":
          triggered.push(await request.json());
          return Response.json(
            { id: "run_1", idempotency_hit: false },
            { status: 201 }
          );
        case "GET /v2/runs/run_1":
          return Response.json({
            id: "run_1",
            kind: "job",
            target: { kind: "job", id: "job_1" },
            project_id: "proj_1",
            status,
            parent_run_id: null,
            replay_of_run_id: null,
            schedule_id: null,
            triggered_by: "api",
            created_at: "2026-12-22T00:00:00Z",
          });
        case "GET /v2/runs/run_1/stream": {
          const stream = makeEvents();
          runStreams.push(stream);
          return new Response(stream.readable, events);
        }
        case "GET /v2/runs/run_1/chunk-stream":
          return new Response(text.readable, events);
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  return {
    server,
    paths,
    triggered,
    text,
    runStreams,
    /** Moves the run to a status and tells every open stream. */
    move: async (next: string, more: object = {}) => {
      status = next;
      await Promise.all(
        runStreams.map((stream) =>
          stream.send({ type: "status_change", status: next, ...more })
        )
      );
    },
  };
};

/** The server of the app: its page, its script, and the route that checks the session and adds the API key. */
const makeApp = (script: string, strait: URL) =>
  serve({
    port: 0,
    idleTimeout: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/") {
        return new Response(
          `<!doctype html><html data-session="${SESSION}"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/page.js"></script></html>`,
          { headers: { "content-type": "text/html" } }
        );
      }
      if (url.pathname === "/page.js") {
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      }
      if (!url.pathname.startsWith("/api/strait/")) {
        return new Response(null, { status: 404 });
      }
      if (request.headers.get("authorization") !== `Bearer ${SESSION}`) {
        return new Response(null, { status: 401 });
      }
      const headers = new Headers(request.headers);
      headers.set("authorization", `Bearer ${API_KEY}`);
      const path = url.pathname.slice("/api/strait".length);
      return fetch(new URL(`${path}${url.search}`, strait), {
        method: request.method,
        headers,
        body: request.body,
      });
    },
  });

/** Bundles the page as the bundler of an app does, with the API key in the environment of the build. */
const bundlePage = async (): Promise<string> => {
  const before = process.env.STRAIT_API_KEY;
  process.env.STRAIT_API_KEY = API_KEY;
  try {
    const result = await build({
      entrypoints: [PAGE],
      target: "browser",
      // `@strait/ts` from the source of this repo, so the test needs no build.
      conditions: ["bun"],
      define: { "process.env.NODE_ENV": '"production"' },
    });
    return (await result.outputs[0]?.text()) ?? "";
  } finally {
    if (before === undefined) {
      delete process.env.STRAIT_API_KEY;
    } else {
      process.env.STRAIT_API_KEY = before;
    }
  }
};

/** Everything that crossed between the browser and the network: each request, and each answer with its body. */
const watch = (page: Page) => {
  const requests: PageRequest[] = [];
  page.on("request", (request) => {
    requests.push(request);
  });
  return async () =>
    await Promise.all(
      requests.map(async (request) => {
        const response = await request.response();
        return {
          url: request.url(),
          sent: JSON.stringify([
            request.url(),
            await request.allHeaders(),
            request.postData(),
          ]),
          got: JSON.stringify([
            await response?.allHeaders(),
            await response?.text(),
          ]),
        };
      })
    );
};

let browser: Browser | undefined;
beforeAll(async () => {
  if (executablePath !== undefined) {
    browser = await chromium.launch({ executablePath, headless: true });
  }
}, TIMEOUT_MS);
afterAll(async () => {
  await browser?.close();
});

const NAME =
  "C9: a page starts a job and follows its run and its text, and never holds the API key";

if (executablePath === undefined && !REQUIRED) {
  test.skip(`${NAME} (${HINT})`, () => undefined);
} else {
  test(
    NAME,
    async () => {
      if (browser === undefined) {
        throw new Error(HINT);
      }
      const strait = makeStrait();
      const app = makeApp(await bundlePage(), strait.server.url);
      try {
        const page = await browser.newPage();
        const problems: string[] = [];
        page.on("pageerror", (error) => problems.push(String(error)));
        page.on("console", (message) => {
          problems.push(message.text());
        });
        const traffic = watch(page);
        const shows = async (id: string, value: string) => {
          try {
            await page
              .locator(`#${id}:text-is(${JSON.stringify(value)})`)
              .waitFor({ timeout: 10_000 });
          } catch (cause) {
            const body = await page.locator("body").innerText();
            throw new Error(
              `the page never showed ${value} in #${id}. ${JSON.stringify({ body, problems, calls: strait.paths })}`,
              { cause }
            );
          }
        };

        await page.goto(app.url.href);
        await shows("refusal", "strait.invalid_config apiKey");
        await page.getByRole("button", { name: "Start" }).click();
        await shows("read", "run_1");
        // Both hooks must follow the run before it moves: a message has no replay.
        const deadline = Date.now() + 10_000;
        while (strait.runStreams.length < 2 && Date.now() < deadline) {
          // biome-ignore lint/performance/noAwaitInLoops: waits for the page
          await page.waitForTimeout(10);
        }

        // Each message shows while its stream is still open, so nothing between held it back.
        await strait.move("running");
        await shows("live", "running");
        await shows("status", "running");
        await strait.text.send({ type: "chunk", chunk: "Hel" });
        await shows("text", "Hel");
        await strait.text.send({ type: "chunk", chunk: "lo", done: true });
        await shows("text", "Hello");
        await shows("done", "true");
        await strait.move("completed", { result: { total: 42 } });
        await shows("live", "completed");
        await shows("status", "completed");
        await shows("result", '{"total":42}');
        await strait.text.end();
        await Promise.all(strait.runStreams.map((stream) => stream.end()));

        expect(await page.locator("#error").textContent()).toBe("");
        expect(await page.locator("#trigger-error").textContent()).toBe("");
        expect(problems).toEqual([]);
        expect(strait.triggered).toEqual([{ payload: { sku: "ABC" } }]);

        const seen = await traffic();
        // What was searched is what the page did: its two files, and each call that reached Strait.
        const calls = seen.filter(({ url }) => url.includes("/api/strait/"));
        expect(calls.length).toBe(strait.paths.length);
        expect(new Set(strait.paths)).toEqual(
          new Set([
            "POST /v2/jobs/job_1/trigger",
            "GET /v2/runs/run_1",
            "GET /v2/runs/run_1/stream",
            "GET /v2/runs/run_1/chunk-stream",
          ])
        );
        expect(calls.every(({ sent }) => sent.includes(SESSION))).toBe(true);
        expect(seen.find(({ url }) => url.endsWith("/page.js"))?.got).toContain(
          "chunk-stream"
        );
        const withKey = seen.filter(({ sent, got }) =>
          `${sent}${got}`.includes(API_KEY)
        );
        expect(withKey.map(({ url }) => url)).toEqual([]);
      } finally {
        await Promise.all([app.stop(true), strait.server.stop(true)]);
      }
    },
    TIMEOUT_MS
  );
}
