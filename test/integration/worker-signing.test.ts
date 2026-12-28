/**
 * Signed workflow calls against the real server: the signing secret of workers is made, rotated and deleted over the
 * REST API, and a worker with the secret runs its workflows, or refuses them without running any code. Opt-in;
 * `test/integration/gateway.sh` starts a server and runs this file.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { sleep } from "bun";
import type { LogEntry, RunId } from "../../src/index";
import { createClient, defineWorkflow } from "../../src/index";
import { createWorker } from "../../src/worker";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";

const client = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });

/** What ran, as `<run> <step>`. */
const ran: string[] = [];
const flow = defineWorkflow(
  { slug: "live-signed" },
  async (input: { readonly text: string }, step, ctx) => {
    const size = await step.run("first", () => {
      ran.push(`${ctx.runId} first`);
      return input.text.length;
    });
    // The run goes on in another call, with a journal.
    await step.sleep("pause", "1s");
    return await step.run("second", () => {
      ran.push(`${ctx.runId} second`);
      return size * 2;
    });
  }
);

/** Runs `use` with a worker of these secrets, and gives what the worker logged. */
const withWorker = async (
  workerSigningSecret: string | readonly string[] | undefined,
  use: (codes: () => readonly (string | undefined)[]) => Promise<void>
) => {
  const entries: LogEntry[] = [];
  const worker = createWorker({
    address: ADDRESS,
    apiKey: API_KEY,
    apiUrl: API_URL,
    codeVersion: "signed-1",
    workflows: [flow],
    workerSigningSecret,
    logger: (entry) => entries.push(entry),
  });
  await worker.start();
  try {
    await use(() =>
      entries
        .filter(({ event }) => event === "attempt_failed")
        .map(({ code }) => code)
    );
  } finally {
    await worker.stop();
  }
};

const started = async (): Promise<RunId> =>
  (await client.trigger(flow, { text: "héllo" })).id;

const until = async (what: string, isTrue: () => Promise<boolean>) => {
  const deadline = Date.now() + 60_000;
  // biome-ignore lint/performance/noAwaitInLoops: polling until it is so
  while (!(await isTrue())) {
    if (Date.now() > deadline) {
      throw new Error(`not in 60 s: ${what}`);
    }
    await sleep(100);
  }
};

const completes = async (runId: RunId) => {
  await until(`${runId} completes`, async () => {
    const { status } = await client.runs.get({ path: { run_id: runId } });
    return status === "completed";
  });
  expect(ran.filter((each) => each.startsWith(runId))).toEqual([
    `${runId} first`,
    `${runId} second`,
  ]);
};

/** The worker refuses the call of a new run with `code`, and none of the workflow runs. */
const refuses = async (
  codes: () => readonly (string | undefined)[],
  code: string
): Promise<RunId> => {
  const runId = await started();
  await until(`the worker refuses with ${code}`, () =>
    Promise.resolve(codes().includes(code))
  );
  expect(new Set(codes())).toEqual(new Set([code]));
  expect(ran.filter((each) => each.startsWith(runId))).toEqual([]);
  return runId;
};

const rotate = async (grace_period_secs?: number) =>
  (await client.workers.rotateSigningSecret({ body: { grace_period_secs } }))
    .secret;
const status = (error: unknown) => (error as { status?: number }).status;

describe.skipIf(!live)("signed workflow calls on a real server", () => {
  afterAll(async () => {
    // The tests after this one have workers without the secret, which run either way.
    await client.workers.deleteSigningSecret().catch(() => undefined);
  });

  test("the secret is made, rotated and deleted, and a run that was refused completes with the right one", async () => {
    let waiting: RunId | undefined;

    // Strait has no secret: a worker without one runs the call, one with a secret refuses it.
    await withWorker(undefined, async () => completes(await started()));
    await withWorker("whsec_not_in_strait", async (codes) => {
      waiting = await refuses(codes, "strait.unsigned");
    });

    const first = await rotate();
    expect(first).toStartWith("whsec_");
    await withWorker(first, async (codes) => {
      await completes(waiting as RunId);
      await completes(await started());
      expect(codes()).toEqual([]);
    });
    // One without the secret gets its calls as before.
    await withWorker(undefined, async () => completes(await started()));

    // Both sign: the old worker and the new one run.
    const second = await rotate();
    for (const secret of [first, second, [second, first]]) {
      // biome-ignore lint/performance/noAwaitInLoops: one worker at a time, so the call goes to it
      await withWorker(secret, async (codes) => {
        await completes(await started());
        expect(codes()).toEqual([]);
      });
    }

    // The old one ends at once.
    const third = await rotate(0);
    await withWorker(second, async (codes) => {
      waiting = await refuses(codes, "strait.invalid_signature");
    });
    await withWorker(third, async (codes) => {
      await completes(waiting as RunId);
      expect(codes()).toEqual([]);

      // A change works from the next call on, without a new connection.
      await client.workers.deleteSigningSecret();
      waiting = await refuses(codes, "strait.unsigned");
    });
    const gone = await client.workers.getSigningSecret().catch(status);
    expect(gone).toBe(404);
    await withWorker(undefined, () => completes(waiting as RunId));
  }, 300_000);
});
