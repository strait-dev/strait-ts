/**
 * Records the upgrade fixtures: runs each scenario on the published `@strait/ts@0.7.2`, on `serve()` and on a worker,
 * against the in-memory Strait, and writes what crossed the wire to `fixtures/0.7.2/<scenario>.json`.
 *
 *     bun run record:upgrade            # writes the files
 *     bun run record:upgrade --check    # fails when a file differs from what 0.7.2 does
 *
 * The files say what runs in flight look like. A change of this repo never needs a new recording: record again only
 * for a new scenario.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deepEquals, resolveSync } from "bun";
import { resolveCodeVersion } from "strait-ts-0.7.2";
import { serve } from "strait-ts-0.7.2/serve";
import { testWorkflow } from "strait-ts-0.7.2/testing";
import { createWorker } from "strait-ts-0.7.2/worker";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import { InMemoryStrait } from "../../src/workflow/adapters/in-memory-strait";
import type * as Wire from "../../src/workflow/protocol/wire";
import { baseCall } from "../workflow/drive";
import { exposeStrait, STRAIT_API } from "../workflow/http-strait";
import { definitions, stepKeys } from "./definitions-0.7.2";
import { goldenOf } from "./golden";
import type { Scenario, Turn } from "./scenarios";
import { scenarios, stored } from "./scenarios";
import type { Answerer, Fixture, Intake, RecordedCall, Sdk } from "./strait";
import { comparable, outcomeOf, sendCall } from "./strait";
import { makeWorkflows } from "./workflows-0.7.2";

export const FIXTURES = join(import.meta.dir, "fixtures", "0.7.2");
export const oldSdk: Sdk = {
  serve,
  secretOption: "secret",
  createWorker,
  makeWorkflows,
};

const GOLDEN = join(import.meta.dir, "fixtures", "golden-0.7.2.json");

/** The version of the installed package the recorder runs. */
const installed = (): string => {
  const entry = resolveSync("strait-ts-0.7.2", import.meta.dir);
  const file = join(dirname(entry), "..", "package.json");
  return (JSON.parse(readFileSync(file, "utf8")) as { version: string })
    .version;
};
const VERSION = "0.7.2";
/** Where the second page of a journal starts: any step key will do, since the client only sends it back. */
const PAGE = "f".repeat(32);
const FIRST: Turn = { note: "The run started." };

/** Strait for one run, and how it answers the client. */
const open = async (script: StraitScript) => {
  const strait = new InMemoryStrait(script);
  const { token } = await exposeStrait(strait);
  const answer: Answerer = async ({ method, path, body }) => {
    const response = await fetch(`${STRAIT_API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { strait, answer };
};

/** The journal as the next call carries it: a try whose time came waits no longer. */
const rowsOf = (strait: InMemoryStrait, turn: Turn): readonly Wire.Row[] =>
  strait
    .journal()
    .map((row) =>
      row.state === "running"
        ? { ...row, retry_in_ms: turn.retryInMs?.[row.name] ?? 0 }
        : row
    );

/** Runs one scenario on 0.7.2 through one intake. */
export const record = async (
  scenario: Scenario,
  intake: Intake
): Promise<readonly RecordedCall[]> => {
  const calls: RecordedCall[] = [];
  let claim = 0;
  let { workflow } = scenario;

  const drive = async (
    turns: readonly Turn[],
    over: Partial<Wire.Call>,
    withInput: (strait: InMemoryStrait) => Partial<Wire.Call>
  ): Promise<readonly Wire.Row[]> => {
    const pages: Record<string, Wire.StepsPage> = {};
    const { strait, answer } = await open({ ...scenario.script, pages });
    const input = withInput(strait);
    let ends = 0;
    for (const [index, turn] of turns.entries()) {
      turn.act?.(strait);
      ends += turn.act === undefined ? 0 : 1;
      claim += 1;
      workflow = turn.workflow ?? workflow;
      const rows = rowsOf(strait, turn);
      const journal = rows.slice(0, turn.inCall);
      pages[PAGE] = { steps: rows.slice(journal.length) };
      const call: Wire.Call = {
        ...baseCall,
        ...scenario.call,
        ...input,
        ...over,
        claim,
        journal,
        steps: rows.length,
        ...(journal.length === rows.length ? {} : { next: PAGE }),
        ...(ends === 0 ? {} : { seen: ends }),
      };
      // biome-ignore lint/performance/noAwaitInLoops: the calls of a run come one after another
      const exchange = await sendCall({
        sdk: oldSdk,
        intake,
        workflow,
        call,
        answer,
      });
      calls.push({ note: turn.note, workflow, exchange });
      const { outcome } = outcomeOf(exchange);
      const ended = !["waiting", "continue", "stopped"].includes(outcome);
      if (ended !== (index === turns.length - 1)) {
        throw new Error(
          `call ${index + 1} of ${turns.length} ended ${outcome}: ${JSON.stringify(exchange.at(-1)?.body)}`
        );
      }
    }
    return strait.journal();
  };

  const inputOf = (strait: InMemoryStrait): Partial<Wire.Call> =>
    scenario.largeInput === undefined
      ? {}
      : { input_ref: stored(strait, "input", scenario.largeInput) };
  const parent = await drive([FIRST, ...scenario.turns], {}, inputOf);
  if (parent.some((row) => row.type === "defer")) {
    await drive(
      [
        { note: "The run ended, so Strait started its cleanup run." },
        ...(scenario.cleanup ?? []),
      ],
      {
        run_id: `${baseCall.run_id}_cleanup`,
        cleanup: {
          run_id: baseCall.run_id,
          journal: [...parent],
          steps: parent.length,
        },
      },
      inputOf
    );
  }
  return calls;
};

/** Records one scenario on both intakes, which must put the same on the wire. */
export const recordFixture = async (name: string): Promise<Fixture> => {
  const scenario = scenarios[name] as Scenario;
  const calls = await record(scenario, "serve");
  const onWorker = await record(scenario, "worker");
  const wire = (list: readonly RecordedCall[]) =>
    list.map((call) => ({ ...call, exchange: comparable(call.exchange) }));
  if (!deepEquals(wire(calls), wire(onWorker))) {
    throw new Error(`${name}: serve() and the worker differ on the wire`);
  }
  return {
    title: scenario.title,
    recorded_with: `@strait/ts@${installed()}`,
    calls,
  };
};

/** The golden values of the published 0.7.2. */
export const recordGolden = () =>
  goldenOf({
    definitions,
    stepKeys,
    resolveCodeVersion,
    secretOption: "secret",
    serve,
    testWorkflow,
  });

const main = async (): Promise<void> => {
  if (installed() !== VERSION) {
    throw new Error(`the recorder runs ${installed()}, not ${VERSION}`);
  }
  const check = process.argv.includes("--check");
  mkdirSync(FIXTURES, { recursive: true });
  const settle = (what: string, file: string, value: unknown) => {
    const text = `${JSON.stringify(value, null, 2)}\n`;
    if (!check) {
      writeFileSync(file, text);
    } else if (
      !deepEquals(JSON.parse(readFileSync(file, "utf8")), JSON.parse(text))
    ) {
      throw new Error(`${what}: ${VERSION} does not do what its file says`);
    }
    console.log(`${check ? "checked" : "recorded"} ${what}`);
  };
  settle("golden values", GOLDEN, await recordGolden());
  for (const name of Object.keys(scenarios)) {
    // biome-ignore lint/performance/noAwaitInLoops: one scenario at a time, so a failure names it
    const fixture = await recordFixture(name);
    settle(name, join(FIXTURES, `${name}.json`), fixture);
  }
};

if (import.meta.main) {
  await main();
  process.exit(0);
}
