/**
 * Gate C10: what the SDK prints and sends to its loggers holds no secret of the customer. Each surface runs in a
 * process of its own (`surface.ts`) with planted values, so the test reads the whole console of the SDK from outside.
 *
 * The rule: the console never shows an input, an output, a header or a secret that the SDK knows. An entry of
 * {@link CONSOLE_KNOWN} breaks it, and the list may only get shorter. The other places are not the console, so what
 * they hold is no failure; {@link ELSEWHERE} pins it, and a change there is a decision and not an accident.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "bun";
import type { Planted, Report, Sink } from "./planted";
import { leaksIn, PLANTED, SINKS } from "./planted";

const SURFACE = new URL("./surface.ts", import.meta.url).pathname;
const SURFACE_TIMEOUT_MS = 30_000;
const folder = mkdtempSync(join(tmpdir(), "strait-secrets-"));
afterAll(() => {
  rmSync(folder, { recursive: true });
});

const run = async (surface: string) => {
  const file = join(folder, `${surface}.json`);
  const child = spawn([process.execPath, SURFACE, surface, file], {
    stdout: "pipe",
    stderr: "pipe",
    // The settings of this machine must not change what the SDK does.
    env: { PATH: process.env.PATH },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(`the surface ${surface} exited ${code}: ${stderr}`);
  }
  return {
    stdout,
    stderr,
    report: JSON.parse(readFileSync(file, "utf8")) as Report,
  };
};

/** The leaks to the console that are known today, by surface. None: keep it so. */
const CONSOLE_KNOWN: Readonly<Record<string, readonly Planted[]>> = {};

/** The planted values that reach another place, by surface. */
const ELSEWHERE: Readonly<
  Record<string, Partial<Record<Sink, readonly Planted[]>>>
> = {
  // The text of the error that ended a workflow is the message of its notice, as the code of the customer wrote it.
  worker: { notices: ["API key", "signing secret", "run token", "input"] },
  // The text of a refusal is the text of the server, which repeats a value in this test.
  client: { errors: ["input"] },
  // `withStrait` logs each tool call with its input to the logs of the run, in Strait.
  ai: { "run logs": ["input"] },
};

/** A part of what each surface must have run, so that no silent surface passes. */
const MUST_RUN: Readonly<Record<string, readonly string[]>> = {
  worker: ["works: success", "throws: failed", "workflow: failed"],
  "worker without onNotice": [
    "works: success",
    "throws: failed",
    "workflow: failed",
  ],
  serve: ["works: 200", "throws: 500", "bad signature: 401", "workflow: 200"],
  client: ["trigger: an error page", "trigger in Effect: a busy server"],
  ai: ["ask: 200", "ask: 500"],
};

for (const [surface, mustRun] of Object.entries(MUST_RUN)) {
  test(
    `C10: ${surface} prints no planted secret, input, output or header`,
    async () => {
      const { stdout, stderr, report } = await run(surface);
      expect(report.ran).toEqual(expect.arrayContaining([...mustRun]));
      expect(leaksIn(`${stdout}\n${stderr}`)).toEqual([
        ...(CONSOLE_KNOWN[surface] ?? []),
      ]);
      const elsewhere = Object.fromEntries(
        SINKS.map((sink) => [sink, leaksIn(report[sink].join("\n"))]).filter(
          ([, leaks]) => leaks?.length !== 0
        )
      );
      expect(elsewhere).toEqual(ELSEWHERE[surface] ?? {});
    },
    SURFACE_TIMEOUT_MS
  );
}

test("C10: the places that must hold something were read", async () => {
  const [client, ai, serve] = await Promise.all(
    ["client", "ai", "serve"].map(run)
  );
  expect(client?.report["debug log"].length).toBeGreaterThan(0);
  expect(client?.report.errors.length).toBeGreaterThan(0);
  expect(ai?.report["run logs"].length).toBeGreaterThan(0);
  // The two lines that serve() prints itself today.
  expect(serve?.stdout).toContain("STRAIT SIGNATURE CHECK IS OFF");
  expect(serve?.stderr).toContain("bodyParser: false");
});

test("C10: the search sees a secret on stdout, one cut on stderr, and one in base64", async () => {
  const { stdout, stderr } = await run("canary");
  expect(leaksIn(stdout)).toEqual(["API key"]);
  expect(leaksIn(stderr)).toEqual(["run token"]);
  expect(leaksIn(btoa(PLANTED.header))).toEqual(["header"]);
  expect(leaksIn("nothing planted")).toEqual([]);
});
