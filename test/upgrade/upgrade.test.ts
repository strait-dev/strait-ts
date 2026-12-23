/**
 * C8 of the 0.8.0 plan: a run that started on `@strait/ts@0.7.2` ends on the code of this repo as it would have ended
 * on 0.7.2.
 *
 * `fixtures/0.7.2` holds whole runs of the published 0.7.2: each call Strait sent, each save, value and page the
 * client asked for, and each outcome. A call has no memory of the calls before it: all it knows is on the wire. So a
 * run may be handed to this repo before any of its calls, and the test tries each of them, through `serve()` and
 * through a worker: it sends the recorded call, answers as Strait answered 0.7.2, and wants the same step functions to
 * run with the same step keys, the same requests in the same order, and the same outcome. When every call gives what
 * it gave on 0.7.2, Strait sends the same next one, so the whole run ends the same from every place it may stop at.
 *
 * A failure here means that runs in flight break on the day a customer upgrades. Do not record the fixtures again to
 * make it pass. A difference that is wanted goes into `EXPECTED_CHANGES` with the decision behind it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deepEquals } from "bun";
import { serve } from "../../src/serve/index";
import { createWorker } from "../../src/worker/create";
import type * as Wire from "../../src/workflow/protocol/wire";
import { FIXTURES, recordFixture } from "./record";
import { scenarios } from "./scenarios";
import type {
  Answerer,
  ClientRequest,
  Exchange,
  Fixture,
  Intake,
  RecordedCall,
  Sdk,
} from "./strait";
import { comparable, INTAKES, sendCall } from "./strait";
import { makeWorkflows } from "./workflows";

/**
 * The runs that end otherwise on this repo on purpose: the name of the fixture, the number of the call from 1, and
 * the outcome it has now.
 *
 * - `not-awaited`: decision 6 of the 0.8.0 plan. A run that ends with a step nobody awaited fails and names the step.
 *   docs/workflows.md says what happens to such a run that is in flight.
 * - `invoke`: decision of 0.8.0: a parent that has the definition of its child gets the decoded output, as the types of
 *   `step.invoke` say. `paid` was the text "1250" and is the number 1250 its schema gives. A field the schema does not
 *   name (`extra`) is gone; the run goes on and completes as before.
 */
const EXPECTED_CHANGES: Readonly<
  Record<string, Readonly<Record<number, Partial<Wire.Outcome>>>>
> = {
  "not-awaited": {
    2: {
      outcome: "failed",
      error: {
        type: "strait.step_not_awaited",
        message: expect.stringContaining('step.run("audit")'),
        retry: false,
      },
    },
  },
  invoke: {
    6: {
      outcome: "completed",
      output: {
        email: { id: "em_1" },
        paid: { paid: 1250 },
        declined: { typed: true, type: "card_declined" },
        broken: { type: "strait.child_failed" },
        echo: { at: "2026-12-22T00:00:00.000Z" },
      },
    },
  },
};

const newSdk: Sdk = {
  serve,
  secretOption: "signingSecret",
  createWorker,
  makeWorkflows,
};

const fixtureOf = (name: string): Fixture =>
  JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8")) as Fixture;

/** Answers a request as Strait answered the same request of 0.7.2. One it did not send loses the claim. */
const playback = (recorded: readonly Exchange[]): Answerer => {
  const left: { readonly asked: Exchange; readonly answered: Exchange }[] = [];
  for (const [index, asked] of recorded.entries()) {
    const answered = recorded[index + 1];
    if (asked.from === "client" && asked.path && answered) {
      left.push({ asked, answered });
    }
  }
  const same = (asked: Exchange, request: ClientRequest): boolean =>
    asked.method === request.method &&
    asked.path === request.path &&
    deepEquals(asked.body, request.body);
  return (request) => {
    const at = left.findIndex(({ asked }) => same(asked, request));
    const [found] = at === -1 ? [] : left.splice(at, 1);
    return Promise.resolve(
      found === undefined
        ? {
            status: 409,
            body: {
              error: {
                code: "claim_lost",
                message: "0.7.2 did not send this request",
              },
              request_id: "req_playback",
            },
          }
        : {
            status: found.answered.status ?? 200,
            body: found.answered.body,
          }
    );
  };
};

/** Sends one recorded call to an SDK and gives what it put on the wire. */
const continueRun = (
  recorded: RecordedCall,
  sdk: Sdk,
  intake: Intake
): Promise<readonly Exchange[]> =>
  sendCall({
    sdk,
    intake,
    workflow: recorded.workflow,
    call: recorded.exchange[0]?.body as Wire.Call,
    answer: playback(recorded.exchange),
  });

const names = Object.keys(scenarios);

test("C8: there is one fixture for each scenario", () => {
  expect(readdirSync(FIXTURES).sort()).toEqual(
    names.map((name) => `${name}.json`).sort()
  );
});

describe("C8: the fixtures are what the published 0.7.2 does", () => {
  for (const name of names) {
    test(name, async () => {
      expect(JSON.parse(JSON.stringify(await recordFixture(name)))).toEqual(
        fixtureOf(name)
      );
    });
  }
});

for (const intake of INTAKES) {
  describe(`C8: a run of 0.7.2 goes on with this repo on ${intake}`, () => {
    for (const name of names) {
      const { calls, title } = fixtureOf(name);
      for (const [index, recorded] of calls.entries()) {
        test(`${name}, call ${index + 1} of ${calls.length}: ${title}. ${recorded.note}`, async () => {
          const got = await continueRun(recorded, newSdk, intake);
          const change = EXPECTED_CHANGES[name]?.[index + 1];
          if (change === undefined) {
            expect(comparable(got)).toEqual(comparable(recorded.exchange));
          } else {
            expect(got).not.toEqual(recorded.exchange);
            expect(got.at(-1)?.body).toMatchObject(change);
          }
        });
      }
    }
  });
}

/**
 * What a broken SDK would put on the wire, planted the other way round: the recording says what a correct 0.7.2 did
 * otherwise, and this repo must be found to differ from it. Each keeps the test above honest.
 */
describe("C8: the comparison catches", () => {
  const planted: readonly {
    readonly what: string;
    readonly fixture: string;
    readonly call: number;
    readonly from: string;
    readonly to: string;
  }[] = [
    {
      what: "another step key of a wait",
      fixture: "sleep",
      call: 1,
      from: '"d56094c0f5af60058a35c4d3f6a35795"',
      to: '"d56094c0f5af60058a35c4d3f6a35796"',
    },
    {
      what: "another step key of a step that runs",
      fixture: "repeated",
      call: 2,
      from: '"counter":1',
      to: '"counter":2',
    },
    {
      what: "another encoding of a Date",
      fixture: "values",
      call: 1,
      from: '"name":"date","type":"run","state":"completed","result":"2026-12-22T10:20:30.456Z"',
      to: '"name":"date","type":"run","state":"completed","result":1797934830456',
    },
    {
      what: "a null in place of an undefined result",
      fixture: "values",
      call: 1,
      from: '"name":"undefined","type":"run","state":"completed"',
      to: '"name":"undefined","type":"run","state":"completed","result":null',
    },
    {
      what: "another encoding of the output",
      fixture: "date-output",
      call: 2,
      from: '"output":"2026-12-22T10:20:30.456Z"',
      to: '"output":{}',
    },
    {
      what: "another timeout of a wait",
      fixture: "event",
      call: 1,
      from: '"timeout_ms":259200000',
      to: '"timeout_ms":259200',
    },
    {
      what: "another type of wait",
      fixture: "sleep-until",
      call: 1,
      from: '"type":"sleep_until"',
      to: '"type":"sleep"',
    },
  ];
  for (const { what, fixture, call, from, to } of planted) {
    for (const intake of INTAKES) {
      test(`${what}, on ${intake}`, async () => {
        const recorded = fixtureOf(fixture).calls[call - 1] as RecordedCall;
        const text = JSON.stringify(recorded.exchange);
        expect(text).toContain(from);
        const changed = {
          ...recorded,
          // The call itself stays as it is: only what the client sent is changed.
          exchange: [
            recorded.exchange[0] as Exchange,
            ...(JSON.parse(
              JSON.stringify(recorded.exchange.slice(1)).replace(from, to)
            ) as Exchange[]),
          ],
        };
        expect(changed.exchange).not.toEqual(recorded.exchange);
        const got = await continueRun(changed, newSdk, intake);
        expect(comparable(got)).not.toEqual(comparable(changed.exchange));
      });
    }
  }
});
