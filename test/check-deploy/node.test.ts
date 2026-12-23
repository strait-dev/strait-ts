/** `runCheckDeploy`: what it prints, and the exit code of the process, also when the code of a workflow misbehaves. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { serve, sleep, spawn } from "bun";
import { reportText } from "../../src/check-deploy/report";
import type { DeployCheck } from "../../src/index";
import { defineApp, defineWorkflow, RunId } from "../../src/index";
import { runCheckDeploy } from "../../src/node/index";
import type { FakeRun } from "./world";
import { clientOf, project } from "./world";

const APP = fileURLToPath(new URL("ci-app.ts", import.meta.url));
const fits: FakeRun = {
  id: "run_1",
  slug: "flow",
  input: "planted-input",
  journal: [
    { name: "a", type: "run", state: "completed", result: "planted-result" },
  ],
};
const breaks: FakeRun = {
  ...fits,
  id: "run_2",
  codeVersion: "v1",
  journal: [{ name: "old", type: "run", state: "completed" }],
};
const unknown: FakeRun = { id: "run_3", slug: "other" };

/** Runs the CI step in a process against a project over HTTP. */
const ci = async (
  runs: readonly FakeRun[],
  env: Readonly<Record<string, string>> = {}
) => {
  const { fetch, seen } = project({ runs });
  const server = serve({
    port: 0,
    fetch: async (request) => fetch(request.url, request),
  });
  const child = spawn([process.execPath, APP], {
    env: {
      ...process.env,
      STRAIT_API_URL: `http://localhost:${server.port}`,
      STRAIT_API_KEY: "strait_read_only",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  await server.stop(true);
  expect(seen.every(({ method }) => method === "GET")).toBe(true);
  expect(out + err).not.toContain("planted");
  expect(out).not.toContain("A STEP RAN");
  return { code, out, err };
};

describe("the process", () => {
  /** Every process at once: each waits for itself. */
  const started = {
    fits: () => ci([fits]),
    breaks: () => ci([fits, breaks]),
    unknown: () => ci([fits, unknown]),
    warned: () => ci([fits, unknown], { UNCHECKED: "warn" }),
    breaksWarned: () => ci([breaks, unknown], { UNCHECKED: "warn" }),
    hang: () => ci([fits], { CODE: "hang" }),
    exit: () => ci([fits], { CODE: "exit" }),
    lateExit: () => ci([breaks], { CODE: "late-exit" }),
    loop: () => ci([fits], { CODE: "loop" }),
    microtasks: () => ci([fits], { CODE: "microtasks" }),
  };
  type Name = keyof typeof started;
  const results = new Map<string, Awaited<ReturnType<typeof ci>>>();
  beforeAll(async () => {
    await Promise.all(
      Object.entries(started).map(async ([name, start]) =>
        results.set(name, await start())
      )
    );
  }, 60_000);
  afterAll(() => results.clear());
  const of = (name: Name) => {
    const result = results.get(name);
    if (result === undefined) {
      throw new Error(`${name} did not run`);
    }
    return result;
  };

  test("ends with 0 when every run fits", () => {
    expect(of("fits")).toMatchObject({ code: 0, err: "" });
    expect(of("fits").out).toContain("Open workflow runs: 1 ok, 0 that break");
  });

  test("ends with 1 when a run breaks, and prints its id and step", () => {
    const { code, out } = of("breaks");
    expect(code).toBe(1);
    expect(out).toContain(
      "run_2 breaks (workflow flow, waiting, code version v1)"
    );
    expect(out).toContain('run "old"');
    expect(of("breaksWarned").code).toBe(1);
  });

  test("a run that was not checked gives 1, or only a line with unchecked warn", () => {
    expect(of("unknown").code).toBe(1);
    expect(of("warned").code).toBe(0);
    expect(of("warned").out).toContain("run_3 not checked");
    expect(of("warned").out).toContain("Result: not checked");
  });

  test("code that never settles ends at its timeout", () => {
    expect(of("hang").code).toBe(1);
    expect(of("hang").out).toContain("run_1 not checked");
  });

  test("code that ends the process with 0 does not pass the check", () => {
    expect(of("exit").code).toBe(1);
    expect(of("exit").out).not.toContain("CHECKED");
    expect(of("lateExit").code).toBe(1);
    expect(of("lateExit").out).toContain("CHECKED");
  });

  test.each(["loop", "microtasks"] as const)(
    "code that blocks the process (%s) is stopped, with the run it was at",
    (name) => {
      const { code, err, out } = of(name);
      expect(code).not.toBe(0);
      expect(err).toContain("Runs at work: run_1");
      expect(out).not.toContain("CHECKED");
    }
  );
});

test("a check that cannot list the runs leaves the exit code at 1", async () => {
  const before = process.exitCode;
  const { fetch } = project({
    runs: [],
    me: { kind: "user", permissions: null },
  });
  const flow = defineWorkflow({ slug: "flow" }, async () => null);
  const app = defineApp({ workflows: [flow] });
  const given = await runCheckDeploy(clientOf(fetch), app).then(
    () => "passed",
    () => process.exitCode
  );
  process.exitCode = before ?? 0;
  expect(given).toBe(1);
});

test("the report names the project, the environment and the ignored runs", () => {
  const check: DeployCheck = {
    result: "not_checked",
    project: { id: "proj_1", name: "Shop" },
    environment: null,
    ignored: 2,
    runs: [
      {
        runId: RunId("run_1"),
        workflow: null,
        status: "queued",
        codeVersion: null,
        result: "not_checked",
        reason: "workflow_unknown",
        message: "Why.",
      },
    ],
  };
  expect(reportText(check)).toBe(
    [
      "Project: Shop (proj_1)",
      "Environment: every environment of the project",
      "  run_1 not checked (unknown workflow, queued, no code version yet)",
      "    Why.",
      "Open workflow runs: 0 ok, 0 that break, 1 not checked, 2 of ignored workflows",
      "Result: not checked",
    ].join("\n")
  );
  expect(
    reportText({ ...check, environment: { id: "env_1" }, ignored: 0 })
  ).toContain("Environment: env_1\n");
});

test("the answer is printed and given back, and a passed check leaves the exit code that was there", async () => {
  const before = process.exitCode;
  const print = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const check = await runCheckDeploy(
      clientOf(project({ runs: [fits] }).fetch),
      defineApp({
        workflows: [
          // Long enough for the watchdog to see the process alive.
          defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
            await sleep(250);
            await step.run("a", () => undefined);
          }),
        ],
      })
    );
    expect(check.result).toBe("ok");
    expect(print.mock.calls.flat().join("\n")).toContain("Result: ok");
    expect(process.exitCode ?? 0).toBe(before ?? 0);
  } finally {
    print.mockRestore();
    process.exitCode = before ?? 0;
  }
});
