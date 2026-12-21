/**
 * The crash switch in a real process: `bun main.ts start` with `STRAIT_CONFORMANCE_CRASH_AFTER=charge` gets one
 * signed workflow call from the driver of `test/workflow`, exits with code 86 right after the save of `charge`, and a
 * new process with the same switch goes on from the journal without running `charge` again. Repo only: it uses the
 * fake Strait API of `test/workflow/http-strait.ts`.
 */
import { expect, test } from "bun:test";
import { sleep, spawn } from "bun";
import { baseCall, Drive, WORKFLOW_SECRET } from "../workflow/drive";
import { STRAIT_API } from "../workflow/http-strait";
import { CRASH_EXIT_CODE } from "./config";

const MAIN = new URL("./main.ts", import.meta.url).pathname;

/** Starts the app and waits for `/healthz`. */
const startApp = async (port: number) => {
  const app = spawn(["bun", MAIN, "start"], {
    env: {
      ...process.env,
      PORT: String(port),
      STRAIT_API_URL: STRAIT_API,
      STRAIT_SIGNING_SECRET: WORKFLOW_SECRET,
      STRAIT_CODE_VERSION: "v1",
      STRAIT_CONFORMANCE_MODE: "serve",
      STRAIT_CONFORMANCE_CRASH_AFTER: "charge",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  for (let tries = 0; tries < 100; tries += 1) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: polling until the app is up
      const health = await fetch(`http://localhost:${port}/healthz`);
      if (health.ok) {
        return app;
      }
    } catch {
      // not up yet
    }
    await sleep(50);
  }
  app.kill();
  throw new Error(`the conformance app did not start on port ${port}`);
};

/** Sends a call of the drive to the app over HTTP. */
const sendTo = async (port: number, request: Request) =>
  fetch(`http://localhost:${port}/api/strait`, {
    method: "POST",
    headers: request.headers,
    body: await request.text(),
  });

test("conformance app: the crash switch exits the process right after the save of the named step, and a new process goes on from the journal", async () => {
  const port = 41_000 + (process.pid % 2000);
  const drive = new Drive({
    call: {
      workflow: "conformance-flow",
      code_version: "v1",
      input: { orderId: "ord_crash" },
    },
  });

  const first = await startApp(port);
  const crashed = await sendTo(
    port,
    await drive.request(drive.nextCall())
  ).then(
    () => "answered",
    () => "dropped"
  );
  expect(await first.exited).toBe(CRASH_EXIT_CODE);
  expect(crashed).toBe("dropped");
  expect(drive.strait.journal().map((row) => row.name)).toEqual([
    "release",
    "charge",
  ]);

  const second = await startApp(port);
  try {
    const answer = await sendTo(
      port,
      await drive.request(drive.nextCall({ claim: 2 }))
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      protocol: "1.0",
      outcome: "waiting",
    });
    expect(drive.strait.journal().map((row) => row.name)).toEqual([
      "release",
      "charge",
      "cool-off",
    ]);
  } finally {
    second.kill();
    await second.exited;
  }
  expect(baseCall.protocol).toBe("1.0");
}, 20_000);
