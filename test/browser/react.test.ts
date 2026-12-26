/**
 * Gate C9: the hooks of `@strait/react` in a real Chromium against the real `createBrowserRoute()`, the way the docs
 * say to use both. A page starts a job, follows its run, its output and its text through a dropped connection, and is
 * refused what its user may not have. The key is in no request of the browser, no answer to it, and no file it loaded,
 * and neither is the code or a schema of a job.
 *
 * It uses the Chrome of the machine, the Chromium of Playwright, or the one at `STRAIT_BROWSER_PATH`. Without one the
 * test is skipped, unless `STRAIT_BROWSER_REQUIRED=1`, which CI sets so a missing browser fails.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { build, serve } from "bun";
import type { Browser, Page, Request as PageRequest } from "playwright-core";
import { chromium } from "playwright-core";
import { createBrowserRoute } from "../../src/browser-route/index";
import { sample } from "../support/contract-schema";
import { checkout, JOB_CODE, SCHEMA_TEXT } from "./app";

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
    drop: () => writer.abort(new Error("the connection was cut")),
  };
};

/** Text that Strait and the job may write, and that no page may get. */
const INTERNAL = "connect ECONNREFUSED 10.0.0.7:5432";
const INPUTS: Readonly<Record<string, object>> = {
  run_1: { sku: "ABC" },
  // Of the same job, and started by another user.
  run_9: { sku: "THEIRS" },
};

/** Strait's API for the runs of one job. It takes only the API key, and keeps each call. */
const makeStrait = () => {
  const paths: string[] = [];
  const triggered: unknown[] = [];
  let state: object = { status: "queued" };
  let runStreams: ReturnType<typeof makeEvents>[] = [];
  const text = makeEvents();
  const server = serve({
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      paths.push(`${request.method} ${pathname}`);
      if (request.headers.get("authorization") !== `Bearer ${API_KEY}`) {
        return Response.json(
          {
            error: { code: "authentication_required", message: "no such key" },
          },
          { status: 401 }
        );
      }
      const events = { headers: { "content-type": "text/event-stream" } };
      const job = sample("Job", { id: "job_1", slug: "checkout" });
      const id = pathname.split("/")[3] ?? "";
      switch (`${request.method} ${pathname.replace(id || " ", ":id")}`) {
        case "GET /v2/jobs":
          return Response.json({ data: [job], has_more: false });
        case "GET /v2/jobs/:id":
          return Response.json(job);
        case "POST /v2/jobs/:id/trigger":
          triggered.push(await request.json());
          return Response.json(
            { id: "run_1", idempotency_hit: false },
            { status: 201 }
          );
        case "GET /v2/runs/:id":
          return Response.json({
            id,
            kind: "job",
            target: { kind: "job", id: "job_1" },
            project_id: "proj_1",
            payload: INPUTS[id],
            parent_run_id: null,
            replay_of_run_id: null,
            schedule_id: null,
            triggered_by: "api",
            created_at: "2026-12-22T00:00:00Z",
            ...state,
          });
        case "GET /v2/runs/:id/stream": {
          const stream = makeEvents();
          runStreams.push(stream);
          return new Response(stream.readable, events);
        }
        case "GET /v2/runs/:id/chunk-stream":
          return new Response(text.readable, events);
        default:
          return new Response(null, { status: 404 });
      }
    },
  });
  const streams = () => runStreams.length;
  return {
    server,
    paths,
    triggered,
    text,
    streams,
    /** Changes the run, and tells every open stream unless it is to be missed. */
    move: async (next: object, told: "told" | "missed" = "told") => {
      state = next;
      if (told === "told") {
        await Promise.all(
          runStreams.map((stream) =>
            stream.send({
              type: "status_change",
              error: INTERNAL,
              to: "status" in next ? next.status : undefined,
            })
          )
        );
      }
    },
    /** Cuts every stream of the run. */
    drop: () => {
      const open = runStreams;
      runStreams = [];
      return Promise.allSettled(open.map((stream) => stream.drop()));
    },
  };
};

/** The server of the app: its page, which sets the cookie of the user, its script and its browser route. */
const makeApp = (script: string, strait: URL) => {
  const logged: string[] = [];
  const cookies: string[] = [];
  /** Every piece of every answer of the route. */
  const answered: string[] = [];
  const route = createBrowserRoute({
    allow: [checkout],
    apiKey: API_KEY,
    apiUrl: strait.origin,
    authorize: ({ request, input }) =>
      (request.headers.get("cookie") ?? "").includes(SESSION) &&
      input.sku === "ABC",
    logger: (entry) => logged.push(entry.message),
  });
  const server = serve({
    port: 0,
    idleTimeout: 0,
    routes: {
      "/api/strait/browser": async (request) => {
        cookies.push(request.headers.get("cookie") ?? "");
        const { body, headers, status } = await route(request);
        // The browser drops the text of a stream that a hook has closed, so the answers are kept here.
        const kept = body?.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform: (chunk, controller) => {
              answered.push(new TextDecoder().decode(chunk));
              controller.enqueue(chunk);
            },
          })
        );
        return new Response(kept, { headers, status });
      },
    },
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/page.js") {
        return new Response(script, {
          headers: { "content-type": "text/javascript" },
        });
      }
      if (pathname !== "/") {
        return new Response(null, { status: 404 });
      }
      return new Response(
        `<!doctype html><html><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/page.js"></script></html>`,
        {
          headers: {
            "content-type": "text/html",
            "set-cookie": `session=${SESSION}; HttpOnly; Path=/`,
          },
        }
      );
    },
  });
  return { answered, cookies, logged, server };
};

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
            // What the route answered is kept by the server.
            request.url().includes("/api/strait/browser")
              ? ""
              : await response?.text(),
          ]),
        };
      })
    );
};

let browser: Browser | undefined;
let bundle = "";
beforeAll(async () => {
  if (executablePath !== undefined) {
    bundle = await bundlePage();
    browser = await chromium.launch({ executablePath, headless: true });
  }
}, TIMEOUT_MS);
afterAll(async () => {
  await browser?.close();
});

/** A page of the app in a browser of its own, with everything it says and does. */
const open = async (
  strait: ReturnType<typeof makeStrait>,
  app: ReturnType<typeof makeApp>,
  hash: string
) => {
  if (browser === undefined) {
    throw new Error(HINT);
  }
  const context = await browser.newContext();
  const page = await context.newPage();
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
        .waitFor({ state: "attached", timeout: 5000 });
    } catch (cause) {
      const body = await page.locator("body").innerHTML();
      throw new Error(
        `the page never showed ${value} in #${id}. ${JSON.stringify({ body, problems, calls: strait.paths, logged: app.logged })}`,
        { cause }
      );
    }
  };
  /** The hook of the trigger and the hook of the status each hold a stream. */
  const follows = async (count: number) => {
    const deadline = Date.now() + 5000;
    while (strait.streams() < count) {
      if (Date.now() > deadline) {
        throw new Error(`Strait has ${strait.streams()} open streams`);
      }
      // biome-ignore lint/performance/noAwaitInLoops: waits for the page
      await page.waitForTimeout(10);
    }
  };
  await page.goto(`${app.server.url.href}${hash}`);
  return { context, follows, page, problems, shows, traffic };
};

const withPage = async (
  hash: string,
  use: (
    given: Awaited<ReturnType<typeof open>> & {
      readonly app: ReturnType<typeof makeApp>;
      readonly strait: ReturnType<typeof makeStrait>;
    }
  ) => Promise<void>
) => {
  const strait = makeStrait();
  const app = makeApp(bundle, strait.server.url);
  try {
    const opened = await open(strait, app, hash);
    await use({ ...opened, app, strait });
    await opened.context.close();
  } finally {
    await Promise.all([app.server.stop(true), strait.server.stop(true)]);
  }
};

const inBrowser = (name: string, run: () => Promise<void>) => {
  if (executablePath === undefined && !REQUIRED) {
    test.skip(`${name} (${HINT})`, () => undefined);
  } else {
    // At the same time: each has its own page and its own servers.
    test.concurrent(name, run, TIMEOUT_MS);
  }
};

inBrowser(
  "C9: a page starts a job, follows its run, its output and its text, and never holds the API key or a job",
  () =>
    withPage(
      "",
      async ({ app, follows, page, problems, shows, strait, traffic }) => {
        await shows("refusal", "strait.invalid_config apiKey");
        await page.getByRole("button", { name: "Start" }).click();
        await shows("read", "run_1");
        await shows("status", "queued");
        // Both hooks must follow the run before it moves: a message has no replay.
        await follows(2);

        // Each message shows while its stream is still open, so nothing between held it back.
        await strait.move({ status: "running" });
        await shows("live", "running");
        await shows("status", "running");
        await strait.text.send({ type: "stream_chunk", chunk: "Hel" });
        await shows("text", "Hel");
        await strait.text.send({
          type: "stream_chunk",
          chunk: "lo",
          done: true,
        });
        await shows("text", "Hello");
        await shows("done", "true");
        await strait.move({ status: "completed", result: { total: 42 } });
        await shows("live", "completed");
        await shows("status", "completed");
        await shows("total", "42");
        await shows("connection", "closed");
        await shows("live-connection", "closed");

        expect(await page.locator("#error").textContent()).toBe("");
        expect(await page.locator("#trigger-error").textContent()).toBe("");
        expect(problems).toEqual([]);
        expect(strait.triggered).toEqual([{ payload: { sku: "ABC" } }]);

        const seen = await traffic();
        const calls = seen.filter(({ url }) =>
          url.includes("/api/strait/browser")
        );
        // The trigger, the run for two hooks, and its text.
        expect(calls).toHaveLength(4);
        expect(calls.every(({ sent }) => sent.includes(SESSION))).toBe(true);
        const loaded = seen.find(({ url }) => url.endsWith("/page.js"))?.got;
        // What was searched is the page: it has the slug the hook is given.
        expect(loaded).toContain("checkout");
        expect(app.answered.join("")).toContain('"total":42');
        const holding = (secret: string) =>
          seen
            .filter(({ sent, got }) => `${sent}${got}`.includes(secret))
            .map(({ url }) => url);
        for (const secret of [API_KEY, JOB_CODE, SCHEMA_TEXT, INTERNAL]) {
          expect(holding(secret)).toEqual([]);
        }
      }
    )
);

inBrowser(
  "C9: a dropped connection is opened again, and shows what happened in between",
  () =>
    withPage("", async ({ follows, page, shows, strait }) => {
      await page.getByRole("button", { name: "Start" }).click();
      await follows(2);
      await strait.move({ status: "running" });
      await shows("status", "running");
      await strait.drop();
      await shows("connection", "reconnecting");
      // What was shown stays.
      await shows("status", "running");
      await strait.move({ status: "waiting" }, "missed");
      await shows("status", "waiting");
      await shows("connection", "connected");
      await follows(2);
      await strait.move({
        status: "failed",
        declared_error: {
          type: "card_declined",
          message: "declined",
          data: { last4: "0000" },
        },
      });
      await shows("run-error", "card_declined");
      await shows("connection", "closed");
      await shows("error", "");
    })
);

inBrowser(
  "C9: a job that is not allowed and a run of another user are refused",
  () =>
    withPage("#run_9", async ({ app, page, shows, strait }) => {
      await shows("foreign", "not_found");
      await page.getByRole("button", { name: "Denied" }).click();
      await shows("denied", "forbidden");
      expect(strait.triggered).toEqual([]);
      expect(strait.paths).toEqual([
        "GET /v2/runs/run_9",
        "GET /v2/jobs/job_1",
      ]);
      expect(app.answered.join("")).not.toContain("THEIRS");
    })
);

inBrowser("C9: a page of another site cannot use the cookie of the user", () =>
  withPage("", async ({ app, context, strait }) => {
    // Another port is another origin and the same site, so the browser does send the cookie.
    const evil = serve({
      port: 0,
      fetch: () =>
        new Response("<!doctype html><title>evil</title>", {
          headers: { "content-type": "text/html" },
        }),
    });
    try {
      const page = await context.newPage();
      await page.goto(evil.url.href);
      const target = new URL("/api/strait/browser", app.server.url).href;
      const response = page.waitForEvent("response", (given) =>
        given.url().startsWith(target)
      );
      // A form cannot say application/json, and fetch without CORS cannot either.
      await page.evaluate(
        ([url = "", body = ""]) =>
          fetch(url, {
            method: "POST",
            mode: "no-cors",
            credentials: "include",
            body,
          }).then(() => undefined),
        [target, JSON.stringify({ slug: "checkout", input: { sku: "ABC" } })]
      );
      expect(app.cookies.join()).toContain(SESSION);
      expect((await response).status()).toBe(403);
      expect(strait.paths).toEqual([]);
    } finally {
      await evil.stop(true);
    }
  })
);
