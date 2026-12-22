/** The cases of the serve matrix: calls signed as Strait signs them, sent over a real socket to a host process. */
import { sleep } from "bun";
import { signV1 } from "../../serve/harness";
import { Drive, WORKFLOW_SECRET } from "../../workflow/drive";
import { STRAIT_API } from "../../workflow/http-strait";
import type { MatrixApp } from "./app";
import { same, startProcess } from "./app";
import type { MatrixCase } from "./cases";
import { runCases } from "./cases";

const CODE_VERSION = "matrix";
const MIB = 1024 * 1024;

interface Call {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly job?: string;
  readonly runId?: string;
  /** The body that is signed when it is not the one sent; `null` sends no signature. */
  readonly signed?: string | null;
}

const send = async (endpoint: string, call: Call) => {
  const runId = call.runId ?? "run_matrix";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signed = call.signed === undefined ? call.body : call.signed;
  const response = await fetch(`${endpoint}?strait_job=${call.job ?? "echo"}`, {
    method: "POST",
    body: call.body,
    headers: {
      "content-type": "application/json",
      "x-run-id": runId,
      "x-job-id": "job_matrix",
      "x-attempt": "1",
      "strait-idempotency-key": "idem_matrix",
      "x-strait-timestamp": timestamp,
      ...(signed === null
        ? {}
        : {
            "x-strait-signature": await signV1(
              WORKFLOW_SECRET,
              timestamp,
              runId,
              signed
            ),
          }),
      ...call.headers,
    },
  });
  return { status: response.status, text: await response.text() };
};

const expectAnswer = async (
  endpoint: string,
  call: Call,
  status: number,
  body?: unknown
) => {
  const answer = await send(endpoint, call);
  same(answer.status, status, `status (${answer.text.slice(0, 300)})`);
  if (body !== undefined) {
    same(JSON.parse(answer.text), body, "body");
  }
  return answer.text;
};

const text = (value: string) => JSON.stringify({ text: value });

const CASES: readonly MatrixCase<string>[] = [
  {
    name: "a signed call runs the job",
    run: async (endpoint) => {
      await expectAnswer(endpoint, { body: text("a") }, 200, { echoed: "a" });
    },
  },
  {
    name: "an unsigned call is refused with 401",
    run: async (endpoint) => {
      await expectAnswer(endpoint, { body: text("a"), signed: null }, 401);
    },
  },
  {
    name: "a call whose body changed is refused with 401",
    run: async (endpoint) => {
      await expectAnswer(endpoint, { body: text("b"), signed: text("a") }, 401);
    },
  },
  {
    name: "an input the schema refuses is answered 422",
    run: async (endpoint) => {
      await expectAnswer(endpoint, { body: '{"text":1}' }, 422);
    },
  },
  {
    name: "a describe call lists the jobs and the workflow",
    run: async (endpoint) => {
      const answer = JSON.parse(
        await expectAnswer(
          endpoint,
          {
            body: '{"type":"describe"}',
            runId: "dsc_matrix",
            headers: { "x-strait-call": "describe" },
          },
          200
        )
      ) as {
        readonly code_version: string;
        readonly jobs: readonly { readonly slug: string }[];
        readonly workflows: readonly { readonly slug: string }[];
      };
      same(answer.code_version, CODE_VERSION, "code version");
      same(answer.jobs.map((job) => job.slug).sort(), ["echo", "size"], "jobs");
      same(
        answer.workflows.map((workflow) => workflow.slug),
        ["double"],
        "workflows"
      );
    },
  },
  {
    name: "a workflow call saves its step, and the next call does not save it again",
    run: async (endpoint) => {
      const drive = new Drive({
        call: {
          workflow: "double",
          code_version: CODE_VERSION,
          input: { n: 21 },
        },
      });
      const call = async (claim: number) => {
        const request = await drive.request(drive.nextCall({ claim }));
        const response = await fetch(endpoint, {
          method: "POST",
          headers: request.headers,
          body: await request.text(),
        });
        const answer = await response.text();
        same(response.status, 200, `status (${answer.slice(0, 300)})`);
        return JSON.parse(answer) as {
          readonly outcome: string;
          readonly output: unknown;
        };
      };
      const first = await call(1);
      same(
        [first.outcome, first.output],
        ["completed", { doubled: 42 }],
        "outcome"
      );
      same(
        drive.strait.journal().map((row) => [row.name, row.result]),
        [["double", 42]],
        "journal"
      );
      same(await call(2), first, "outcome of the second call");
      same(drive.requests().length, 1, "saves");
    },
  },
  {
    name: "a body of 200 KB comes back whole",
    run: async (endpoint) => {
      const value = "é".repeat(100_000);
      await expectAnswer(endpoint, { body: text(value) }, 200, {
        echoed: value,
      });
    },
  },
  {
    // serve() reads calls up to 4 MiB (`limits.call_bytes`), and a workflow call carries its journal.
    name: "a body of 3 MiB, under the call limit, is read",
    run: async (endpoint) => {
      await expectAnswer(
        endpoint,
        { job: "size", body: text("a".repeat(3 * MIB)) },
        200,
        { size: 3 * MIB }
      );
    },
  },
];

/** The names of the cases, in order. */
export const SERVE_CASES: readonly string[] = CASES.map(({ name }) => name);

/** Runs every case against one host. `args` is the file of the host and its arguments. */
export const runServeCell = async (
  app: MatrixApp,
  command: readonly string[],
  args: readonly string[]
) => {
  const host = startProcess(app, [...command, ...args], {
    STRAIT_SIGNING_SECRET: WORKFLOW_SECRET,
    STRAIT_API_URL: STRAIT_API,
    STRAIT_CODE_VERSION: CODE_VERSION,
  });
  try {
    return await runCases(
      CASES,
      async () =>
        `http://127.0.0.1:${await host.printed("LISTENING", 20_000)}/api/strait`,
      host.output
    );
  } finally {
    // SIGTERM first, so that the host of workerd stops it too.
    host.child.kill("SIGTERM");
    await Promise.race([host.exited, sleep(3000)]);
    host.child.kill("SIGKILL");
  }
};
