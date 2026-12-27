/**
 * Each template of `create-strait` with npm, pnpm and Bun, from nothing to an answer: made, installed with the packed
 * SDK, typechecked, tested, started without a secret and called, started with one and called again, and registered with
 * a Strait that is checked against the contract. The worker runs a job of a fake gateway.
 *
 *   bun run test:templates
 */
import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { file } from "bun";
import { eachAtMost } from "../runtimes/matrix/app";
import { WorkerCell } from "../runtimes/matrix/worker-cases";
import { startStrait } from "../support/strait-state";
import { goldenServer } from "../worker/fake-gateway";
import type { Manager, Project } from "./project";
import {
  freePort,
  isInstalled,
  listening,
  MANAGERS,
  makeProject,
  prepare,
} from "./project";

const REQUIRED = process.env.STRAIT_TEMPLATES_REQUIRED === "1";
const RUNS = REQUIRED || process.env.STRAIT_TEST_TEMPLATES === "1";
const TEMPLATES = [
  "serve-vercel",
  "serve-cloudflare",
  "worker",
  "serve-hono",
  "serve-bun",
] as const;
type Template = (typeof TEMPLATES)[number];

const SECRET = "a_secret_of_a_test_with_32_characters";
const INPUT = { text: "x".repeat(100) };
const OUTPUT = { summary: "x".repeat(80) };

/** As Node and as Bun count the tests that passed. */
const PASSED = /pass [1-9]|[1-9] pass/u;

const must = async (project: Project, script: string, env = {}) => {
  const { code, output } = await project.script(script, env);
  if (code !== 0) {
    throw new Error(`${script} exited ${code}\n${output}`);
  }
  return output;
};

/** Starts a script on a free port. Wrangler takes the port only as an option. */
const serveOn = async (
  project: Project,
  template: Template,
  script: string
) => {
  const port = await freePort();
  const server = project.start(
    script,
    { PORT: `${port}` },
    template === "serve-cloudflare" ? ["--port", `${port}`] : []
  );
  await listening(server, port).catch(async (error: unknown) => {
    await server.stop();
    throw error;
  });
  return { port, server };
};

/** The addresses of this machine on its networks at which something answers on a port. */
const reachable = async (port: number): Promise<readonly string[]> => {
  const addresses = Object.values(networkInterfaces())
    .flatMap((each) => each ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .map(({ address }) => address);
  const answers = await Promise.all(
    addresses.map((address) =>
      fetch(`http://${address}:${port}/`, {
        signal: AbortSignal.timeout(2000),
      }).then(
        () => [address],
        () => []
      )
    )
  );
  return answers.flat();
};

const checkServe = async (project: Project, template: Template) => {
  const written = () =>
    Promise.all(
      ["AGENTS.md", "tsconfig.json"].map((name) =>
        file(join(project.folder, name)).text()
      )
    );
  const before = await written();
  const local = await serveOn(project, template, "dev");
  try {
    const output = await must(project, "call", { PORT: `${local.port}` });
    expect(output).toContain('200 {"summary":"Hello from Strait"}');
    expect(local.server.output()).toContain("STRAIT SIGNATURE CHECK IS OFF");
    if (template === "serve-hono" || template === "serve-bun") {
      expect(await reachable(local.port)).toEqual([]);
    }
  } finally {
    await local.server.stop();
  }
  // Next.js likes to write in both.
  expect(await written()).toEqual(before);

  // In production without a secret it does not start. Next.js finds out when it builds.
  const production = template === "serve-vercel" ? "build" : "start";
  if (template !== "serve-cloudflare") {
    const refused = await project.script(production, {
      PORT: `${await freePort()}`,
    });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain("STRAIT_SIGNING_SECRET");
  }

  writeFileSync(
    join(project.folder, ".env"),
    `STRAIT_SIGNING_SECRET=${SECRET}\n`
  );
  if (template === "serve-vercel") {
    await must(project, "build");
  }
  const signed = await serveOn(
    project,
    template,
    template === "serve-cloudflare" ? "dev" : "start"
  );
  try {
    const output = await must(project, "call", { PORT: `${signed.port}` });
    expect(output).toContain('200 {"summary":"Hello from Strait"}');
    const unsigned = await fetch(
      `http://localhost:${signed.port}/api/strait?strait_job=summarize`,
      { method: "POST", body: "{}", headers: { "x-run-id": "run_1" } }
    );
    expect(unsigned.status).toBe(401);
  } finally {
    await signed.server.stop();
  }
};

const checkWorker = async (project: Project, manager: Manager) => {
  const refused = await project.script("start");
  expect(refused.code).toBe(1);
  expect(refused.output).toContain("STRAIT_API_KEY");
  writeFileSync(join(project.folder, ".env"), "STRAIT_API_KEY=sk_test\n");
  const withoutUrl = await project.script("start", {
    STRAIT_WORKER_ADDR: "localhost:1",
  });
  expect(withoutUrl.code).toBe(1);
  expect(withoutUrl.output).toContain("STRAIT_API_URL");

  const cell = new WorkerCell(undefined);
  const port = await cell.listen();
  writeFileSync(
    join(project.folder, ".env"),
    `STRAIT_API_KEY=sk_test\nSTRAIT_API_URL=http://localhost:1\nSTRAIT_WORKER_ADDR=localhost:${port}\n`
  );
  const worker = project.start("start");
  try {
    const { jobSlugs } = await cell.accept(20_000);
    expect(jobSlugs).toEqual(["summarize"]);
    await cell.succeeds("summarize", INPUT, OUTPUT);
    const stopped = worker.stop();
    await cell.stream.next("drain", 5000);
    cell.stream.send(goldenServer("drain_confirmed"));
    // pnpm ends by the signal itself and does not give the exit code of the worker.
    expect(await stopped).toBe(manager === "pnpm" ? 143 : 0);
  } finally {
    await worker.stop();
    cell.close();
  }
};

const checkRegister = async (project: Project, template: Template) => {
  const strait = await startStrait();
  try {
    const output = await must(project, "register", {
      STRAIT_API_KEY: "strait_test",
      STRAIT_API_URL: strait.url,
      ...(template === "worker"
        ? {}
        : {
            STRAIT_HANDLER_URL: "https://shop.example.com/api/strait",
            STRAIT_SIGNING_SECRET: SECRET,
          }),
    });
    expect(output).toContain("summarize: created");
    expect(strait.jobs.get("summarize")).toMatchObject({
      dispatch_mode: template === "worker" ? "worker" : "http",
      max_attempts: 5,
    });
  } finally {
    await strait.close();
  }
};

/** Runs one template with one package manager. Gives what failed, or `undefined`. */
const check = async (
  root: string,
  manager: Manager,
  template: Template
): Promise<string | undefined> => {
  let step = "create and install";
  try {
    const project = await makeProject(root, manager, template);
    step = "typecheck";
    await must(project, "typecheck");
    step = "test";
    expect(await must(project, "test")).toMatch(PASSED);
    step = "start and call";
    await (template === "worker"
      ? checkWorker(project, manager)
      : checkServe(project, template));
    step = "register";
    await checkRegister(project, template);
  } catch (error) {
    return `${step}: ${String(error)}`;
  }
};

const cells = MANAGERS.flatMap((manager) =>
  TEMPLATES.map((template) => ({ manager, template }))
);
const managers = MANAGERS.filter(isInstalled);
const prepared = RUNS ? await prepare(managers) : undefined;
// Fifteen projects with their packages: removing them takes a while.
afterAll(() => prepared?.remove(), 120_000);

const results =
  prepared === undefined
    ? []
    : await eachAtMost(
        3,
        cells.filter(({ manager }) => managers.includes(manager)),
        async ({ manager, template }) => ({
          manager,
          template,
          failure: await check(prepared.root, manager, template),
        })
      );

describe("create-strait, from nothing to an answer", () => {
  for (const { manager, template } of cells) {
    const result = results.find(
      (one) => one.manager === manager && one.template === template
    );
    test.skipIf(!REQUIRED && result === undefined)(
      `${template} with ${manager}`,
      () => {
        expect(result).toBeDefined();
        expect(result?.failure).toBeUndefined();
      }
    );
  }
});
