/**
 * The cases of the worker matrix. The gateway is the scripted one of `test/worker/fake-gateway.ts` behind a real HTTP/2
 * server, plain or with TLS, and the worker is `app/worker.js` in a process of its own.
 */
import { readFileSync } from "node:fs";
import type {
  Http2SecureServer,
  Http2Server,
  ServerHttp2Session,
} from "node:http2";
import { createSecureServer, createServer } from "node:http2";
import type { AddressInfo } from "node:net";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import { connectNodeAdapter } from "@connectrpc/connect-node";
import { sleep } from "bun";
import type { TaskAssignment } from "../../../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../../../src/worker/_generated/worker/v1/worker_pb";
import { InMemoryStrait } from "../../../src/workflow/adapters/in-memory-strait";
import type { FakeGateway, FakeStream } from "../../worker/fake-gateway";
import {
  goldenServer,
  makeFakeGateway,
  server,
} from "../../worker/fake-gateway";
import { baseCall } from "../../workflow/drive";
import { exposeStrait, STRAIT_API } from "../../workflow/http-strait";
import { callOnStream } from "../../workflow/stream-gateway";
import type { AppProcess, MatrixApp } from "./app";
import { same, startProcess } from "./app";
import type { MatrixCase } from "./cases";
import { runCases } from "./cases";

const HEARTBEAT_MS = 200;
const IDLE_MS = 2000;
const CODE_VERSION = "matrix";

/** The gateway of one cell, and its worker once it started. */
export class WorkerCell {
  readonly gateway: FakeGateway = makeFakeGateway();
  private readonly sessions = new Set<ServerHttp2Session>();
  private readonly http: Http2Server | Http2SecureServer;
  private runs = 0;
  worker: AppProcess | undefined;
  current: FakeStream | undefined;

  constructor(certificate: MatrixApp["certificate"] | undefined) {
    const handler = connectNodeAdapter({ routes: this.gateway.routes });
    this.http =
      certificate === undefined
        ? createServer(handler)
        : createSecureServer(
            {
              cert: readFileSync(certificate.cert),
              key: readFileSync(certificate.key),
            },
            handler
          );
    this.http.on("session", (session: ServerHttp2Session) => {
      this.sessions.add(session);
      session.on("close", () => this.sessions.delete(session));
      session.on("error", () => undefined);
    });
  }

  listen(): Promise<number> {
    return new Promise((resolve) => {
      this.http.listen(0, "127.0.0.1", () =>
        resolve((this.http.address() as AddressInfo).port)
      );
    });
  }

  close(): void {
    this.dropSockets();
    this.http.close();
  }

  /** Breaks every connection, as a network that goes away does. */
  dropSockets(): void {
    for (const session of this.sessions) {
      session.destroy();
    }
  }

  get stream(): FakeStream {
    if (this.current === undefined) {
      throw new Error("no worker is registered");
    }
    return this.current;
  }

  get process(): AppProcess {
    if (this.worker === undefined) {
      throw new Error("the worker did not start");
    }
    return this.worker;
  }

  /** Takes the next stream of the worker and answers its registration. */
  async accept(timeoutMs: number) {
    const stream = await this.gateway.nextStream(timeoutMs);
    const registration = await stream.next("registration", 5000);
    this.current = stream;
    stream.connect();
    return registration;
  }

  /** Sends a job call and returns its run id. */
  assign(jobSlug: string, payload: unknown): string {
    this.runs += 1;
    const runId = `run_${this.runs}`;
    const golden = goldenServer("task_assignment_job").payload
      .value as TaskAssignment;
    const fields: MessageInitShape<typeof TaskAssignmentSchema> = {
      ...golden,
      // The worker has no signing secret, as the default of the docs.
      hmacSignature: "",
      hmacTimestamp: "",
      jobSlug,
      runId,
      assignmentId: `assignment_${this.runs}`,
      payloadJson: new TextEncoder().encode(JSON.stringify(payload)),
    };
    this.stream.send(
      server({
        payload: {
          case: "taskAssignment",
          value: create(TaskAssignmentSchema, fields),
        },
      })
    );
    return runId;
  }

  /** The next result of a job call, with its output read as JSON. Results of workflow calls are skipped. */
  async result(timeoutMs = 5000) {
    let result = await this.stream.next("taskResult", timeoutMs);
    while (result.workflowOutcome !== undefined) {
      // biome-ignore lint/performance/noAwaitInLoops: the results come one at a time
      result = await this.stream.next("taskResult", timeoutMs);
    }
    return {
      runId: result.runId,
      status: result.status,
      error: result.errorMessage,
      output:
        result.outputJson.length === 0
          ? undefined
          : (JSON.parse(
              new TextDecoder().decode(result.outputJson)
            ) as unknown),
    };
  }

  async succeeds(jobSlug: string, payload: unknown, output: unknown) {
    const runId = this.assign(jobSlug, payload);
    const result = await this.result(8000);
    same([result.runId, result.status], [runId, "success"], result.error);
    same(result.output, output, "output");
  }
}

const CASES: readonly MatrixCase<WorkerCell>[] = [
  {
    name: "a job runs and its output comes back",
    run: (cell) => cell.succeeds("echo", { a: 1 }, { echoed: { a: 1 } }),
  },
  {
    name: "8 calls run at once and each gives its own output",
    run: async (cell) => {
      const expected = Array.from({ length: 8 }, (_, i) => [
        cell.assign("echo", { i }),
        { echoed: { i } },
      ]);
      const results: unknown[] = [];
      while (results.length < expected.length) {
        // biome-ignore lint/performance/noAwaitInLoops: the results come one at a time
        const { runId, output } = await cell.result();
        results.push([runId, output]);
      }
      const sorted = (rows: readonly unknown[]) =>
        rows.map((row) => JSON.stringify(row)).sort();
      same(sorted(results), sorted(expected), "outputs");
    },
  },
  {
    name: "a payload of 200 KB comes back whole",
    run: (cell) => {
      const text = "é".repeat(100_000);
      return cell.succeeds("echo", { text }, { echoed: { text } });
    },
  },
  {
    name: "a job that throws reports the failure and its message",
    run: async (cell) => {
      const runId = cell.assign("fail", {});
      const result = await cell.result();
      same([result.runId, result.status], [runId, "failed"], "result");
      if (!result.error.includes("boom")) {
        throw new Error(`the error does not say why: ${result.error}`);
      }
    },
  },
  {
    name: "a workflow call saves its step, and the next call does not run it again",
    run: async (cell) => {
      const strait = new InMemoryStrait({}, []);
      const { token, save } = await exposeStrait(strait);
      const call = (claim: number) => {
        const journal = strait.journal();
        return callOnStream({
          stream: cell.stream,
          token,
          save,
          assignmentId: `assignment_workflow_${claim}`,
          call: {
            ...baseCall,
            claim,
            workflow: "double",
            code_version: CODE_VERSION,
            input: { n: 21 },
            journal,
            steps: journal.length,
          },
        });
      };
      const first = await call(1);
      same(first.outcome.outcome, "completed", JSON.stringify(first.outcome));
      same(first.saves.length, 1, "saves of the first call");
      same(
        strait.journal().map((row) => [row.name, row.result]),
        [["double", 42]],
        "journal"
      );
      const second = await call(2);
      same(second.saves.length, 0, "saves of the second call");
      same(second.outcome, first.outcome, "outcome of the second call");
      const ran = cell.process.output().split("APP step double").length - 1;
      same(ran, 1, "times the step ran");
    },
  },
  {
    name: "a cancel aborts the signal of the call",
    run: async (cell) => {
      const runId = cell.assign("until-canceled", {});
      await cell.process.printed(`APP started ${runId}`);
      cell.stream.send(
        server({
          payload: {
            case: "cancelTask",
            value: {
              runId,
              assignmentId: runId.replace("run", "assignment"),
              reason: "canceled",
            },
          },
        })
      );
      await cell.process.printed(`APP aborted ${runId}`);
    },
  },
  {
    name: "heartbeats keep an idle stream open",
    run: async (cell) => {
      const { stream } = cell;
      const before = stream.all("heartbeat").length;
      await sleep(IDLE_MS);
      const beats = stream.all("heartbeat").length - before;
      if (beats < IDLE_MS / HEARTBEAT_MS / 2) {
        throw new Error(`${beats} heartbeats in ${IDLE_MS} ms`);
      }
      same(cell.gateway.streams.at(-1) === stream, true, "the same stream");
      await cell.succeeds("echo", { idle: 1 }, { echoed: { idle: 1 } });
    },
  },
  {
    name: "the worker connects again after its socket is destroyed, and works",
    run: async (cell) => {
      cell.dropSockets();
      await cell.accept(8000);
      await cell.succeeds("echo", { again: 1 }, { echoed: { again: 1 } });
    },
  },
  {
    name: "a server drain: the running job ends on its stream, and the worker connects again",
    run: async (cell) => {
      const { stream } = cell;
      const runId = cell.assign("slow", {});
      await cell.process.printed(`APP started ${runId}`);
      stream.send(goldenServer("drain"));
      same((await cell.result()).output, "slow done", "output");
      await stream.workerClosed(5000);
      stream.end();
      same((await cell.accept(8000)).inFlightTasks, [], "in-flight tasks");
      await cell.succeeds("echo", { after: 1 }, { echoed: { after: 1 } });
    },
  },
  {
    name: "SIGTERM drains the running job and the process exits 0",
    run: async (cell) => {
      const { stream, process: worker } = cell;
      const runId = cell.assign("slow", {});
      await worker.printed(`APP started ${runId}`);
      worker.child.kill("SIGTERM");
      await stream.next("drain", 5000);
      stream.send(goldenServer("drain_confirmed"));
      same((await cell.result()).output, "slow done", "output");
      await stream.workerClosed(5000);
      stream.end();
      const code = await Promise.race([
        worker.exited,
        sleep(8000).then(() => "still running after 8 s"),
      ]);
      same(code, 0, "exit");
      await worker.printed("APP closed");
    },
  },
];

const REGISTER = "the worker registers on protocol 1.0 and start() resolves";

/** The names of the cases, in order. */
export const WORKER_CASES: readonly string[] = [
  REGISTER,
  ...CASES.map(({ name }) => name),
];

/** Runs every case on one runtime, with or without TLS. */
export const runWorkerCell = async (
  app: MatrixApp,
  command: readonly string[],
  tls: boolean
) => {
  const cell = new WorkerCell(tls ? app.certificate : undefined);
  const port = await cell.listen();
  const worker = startProcess(app, [...command, "worker.js"], {
    STRAIT_API_KEY: "sk_test_matrix",
    STRAIT_API_URL: STRAIT_API,
    STRAIT_WORKER_ADDR: `${tls ? "https" : "http"}://localhost:${port}`,
    STRAIT_CODE_VERSION: CODE_VERSION,
    MATRIX_HEARTBEAT_MS: String(HEARTBEAT_MS),
    ...(tls
      ? {
          NODE_EXTRA_CA_CERTS: app.certificate.cert,
          MATRIX_CERT: app.certificate.cert,
        }
      : {}),
  });
  cell.worker = worker;
  try {
    const register: MatrixCase<WorkerCell> = {
      name: REGISTER,
      run: async () => {
        const registration = await cell.accept(20_000);
        same(registration.protocolVersion, "1.0", "protocol version");
        await worker.printed("APP connected");
      },
    };
    return await runCases(
      [register, ...CASES],
      () => Promise.resolve(cell),
      worker.output
    );
  } finally {
    worker.child.kill("SIGKILL");
    cell.close();
  }
};
