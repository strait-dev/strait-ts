import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect, Logger, References } from "effect";
import errorsFile from "../../contracts/protocol/workflow/v1/errors.json";
import { refusalDetail, saveActionOf } from "../../src/workflow/core/saver";
import { defineWorkflow } from "../../src/workflow/index";
import { LinkError } from "../../src/workflow/ports/link-error";
import { Telemetry, TelemetryLog } from "../../src/workflow/ports/telemetry";
import type * as Wire from "../../src/workflow/protocol/wire";
import { Counter } from "./counter";
import { Drive } from "./drive";
import { callWith } from "./with-link";

const LONE_SURROGATE = /\p{Surrogate}/u;
const SMALL = { inline_bytes: 1024, steps: 1000, branches: 200 };
const big = "x".repeat(2000);

const answer = (code: string, more: object = {}) => ({
  error: { code, message: "said Strait", ...more },
  request_id: "req_1",
});

/** What the action does, in the words of `errors.json`. */
const inWords = (action: ReturnType<typeof saveActionOf>): string => {
  switch (action._tag) {
    case "SendAgain":
      return "send the same save again";
    case "UploadAgain":
      return "upload the value again and save again, once; then end failed: strait.value_unavailable";
    case "End":
      return action.outcome.outcome === "failed"
        ? `end failed: ${action.outcome.error?.type}`
        : `end ${action.outcome.outcome}`;
    default:
      return "go on";
  }
};

describe("the answer to a save", () => {
  for (const { code, status, client } of errorsFile.save) {
    test(`errors.json: ${status} ${code} is "${client}"`, () => {
      expect(inWords(saveActionOf(status, answer(code)))).toBe(client);
    });
  }

  test("errors.json: a code the client does not know, or no body, is read by its status", () => {
    const cases: readonly (readonly [readonly number[], string])[] = [
      [[401, 403, 404, 409, 410], "end stopped"],
      [[408, 425, 429, 500, 502, 504], "send the same save again"],
      [[402, 418, 422, 302], "end failed: strait.protocol_error"],
    ];
    expect(Object.values(errorsFile.unknown_code)).toEqual(
      cases.map(([, client]) => client)
    );
    for (const [statuses, client] of cases) {
      for (const status of statuses) {
        expect(inWords(saveActionOf(status, answer("brand_new")))).toBe(client);
        expect(inWords(saveActionOf(status, undefined))).toBe(client);
      }
    }
  });

  test("a version refusal says which side to update and the versions Strait speaks", () => {
    const versions = { minimum_version: "2.0", maximum_version: "2.4" };
    const message = (code: string) => {
      const action = saveActionOf(400, answer(code, versions));
      return action._tag === "End" ? action.outcome.error?.message : undefined;
    };
    expect(message("upgrade_required")).toContain("protocol 2.0 to 2.4");
    expect(message("upgrade_required")).toEndWith("Update @strait/ts.");
    expect(message("server_older")).toContain("Update the Strait server");
    expect(message("server_older")).toContain("protocol 2.0 to 2.4");
  });

  test("a wait that Strait asks for is kept", () => {
    expect(
      saveActionOf(429, answer("rate_limited", { retry_after_ms: 1200 }))
    ).toEqual({ _tag: "SendAgain", retryAfterMs: 1200 });
  });

  test("the detail of a refusal names the field and the request, and is cut by characters", () => {
    expect(
      refusalDetail(
        answer("bad_request", { field: "steps.0", details: ["too long", ""] })
      )
    ).toBe(" (said Strait; field steps.0; too long; request req_1)");
    expect(refusalDetail("<html>")).toBe("");
    const long = refusalDetail(
      answer("x", { message: "\u{1f600}".repeat(900) })
    );
    expect([...long].length).toBe(803);
    // A cut in the middle of a surrogate pair would not be valid Unicode.
    expect(long).not.toMatch(LONE_SURROGATE);
    expect(long).toEndWith("...)");
  });
});

describe("a save that names a value Strait lost", () => {
  const lost = (request: number) => ({
    request,
    status: 422,
    code: "value_missing",
  });

  test("a result is uploaded again once, and the save names the new value", async () => {
    const drive = new Drive({
      script: { errors: [lost(1)] },
      call: { limits: SMALL },
    });
    const ran = new Counter();
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("big", () => {
          ran.add("big");
          return big;
        })
      )
    );
    expect(outcome.outcome).toBe("completed");
    expect(ran.get("big")).toBe(1);
    const refs = drive.requests().map((save) => save.steps[0]?.result_ref);
    expect(refs[0]?.key).not.toBe(refs[1]?.key);
    expect(refs[0]?.sha256).toBe(refs[1]?.sha256 as string);
    expect(drive.strait.journal()[0]?.result_ref).toEqual(refs[1]);
  });

  test("the inputs of an invoke and of the branches of a select are uploaded again too", async () => {
    const job = { slug: "resize", run: (input: string) => input };
    const drive = new Drive({
      script: { errors: [lost(1), lost(3)] },
      call: { limits: SMALL },
    });
    const flow = defineWorkflow(
      { name: "flow" },
      async (_input: unknown, step) => {
        await step.invoke("child", job, big);
        await step.select("first", {
          child: { invoke: job, input: big },
          late: { sleep: "1h" },
        });
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("child", { result: 1 });
    expect((await drive.call(flow)).outcome).toBe("waiting");
    const [invoke, invokeAgain, select, selectAgain] = drive
      .requests()
      .map((save) => save.steps[0]);
    expect(invokeAgain?.wait?.input_ref?.key).not.toBe(
      invoke?.wait?.input_ref?.key as string
    );
    expect(invokeAgain?.wait?.invoke).toEqual(invoke?.wait?.invoke);
    expect(selectAgain?.branches?.child?.input_ref?.key).not.toBe(
      select?.branches?.child?.input_ref?.key as string
    );
    expect(selectAgain?.branches?.late).toEqual({ ms: 3_600_000 });
  });

  test("a value that is missing a second time ends the call", async () => {
    const drive = new Drive({
      script: { errors: [lost(1), lost(2)] },
      call: { limits: SMALL },
    });
    const outcome = await drive.call(
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("big", () => big)
      )
    );
    expect(outcome.error?.type).toBe("strait.value_unavailable");
    expect(drive.strait.requests).toHaveLength(2);
  });

  test("an upload that fails the second time ends the call", async () => {
    const drive = new Drive({
      script: { errors: [lost(1)] },
      call: { limits: SMALL },
    });
    let uploads = 0;
    const { outcome } = await callWith(
      drive,
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("big", () => big)
      ),
      {
        store: (store) => ({
          upload: (bytes) => {
            uploads += 1;
            return uploads === 1
              ? store.upload(bytes)
              : Effect.fail(new LinkError({ message: "storage is down" }));
          },
        }),
      }
    );
    expect(uploads).toBe(2);
    expect(outcome.error?.type).toBe("strait.value_unavailable");
  });
});

describe("a save with no usable answer", () => {
  const two = (ran: Counter) =>
    defineWorkflow({ name: "flow" }, async (_input: unknown, step) => {
      await step.run("a", () => {
        ran.add("a");
        return 1;
      });
      return step.run("b", () => {
        ran.add("b");
        return 2;
      });
    });

  test("a lost answer is sent again with the same bytes, after 50 to 100 ms, and the step runs once", async () => {
    const drive = new Drive();
    const ran = new Counter();
    let lostOnce = false;
    const { outcome, events } = await callWith(drive, two(ran), {
      link: (link) => ({
        save: (body) =>
          Effect.gen(function* () {
            const saved = yield* link.save(body);
            if (!lostOnce) {
              lostOnce = true;
              return yield* new LinkError({ message: "the connection closed" });
            }
            return saved;
          }),
      }),
    });
    expect(outcome).toMatchObject({ outcome: "completed", output: 2 });
    expect(drive.strait.requests[1]).toBe(drive.strait.requests[0] as string);
    expect([ran.get("a"), ran.get("b")]).toEqual([1, 1]);
    const again = events.filter((event) => event.kind === "save_sent_again");
    expect(again).toHaveLength(1);
    expect(again[0]?.delayMs).toBeGreaterThanOrEqual(50);
    expect(again[0]?.delayMs).toBeLessThan(100);
  });

  test("a wait that Strait asks for past the timeout of the call stops it at once", async () => {
    const drive = new Drive();
    const started = performance.now();
    const { outcome } = await callWith(
      drive,
      two(new Counter()),
      {
        link: () => ({
          save: () =>
            Effect.succeed({
              status: 429,
              body: JSON.stringify(
                answer("rate_limited", { retry_after_ms: 30_000 })
              ),
            }),
        }),
      },
      { timeout_ms: 10_000 }
    );
    expect(outcome.outcome).toBe("stopped");
    expect(outcome.message).toContain("until the timeout of the call");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("an answer the client cannot read ends the call: it is never taken as saved", async () => {
    for (const body of [
      "<html>200 OK</html>",
      "{}",
      '{"saved":[]}',
      '{"saved":[{"state":"nonsense"}]}',
    ]) {
      const ran = new Counter();
      // biome-ignore lint/performance/noAwaitInLoops: one call after the other
      const { outcome } = await callWith(new Drive(), two(ran), {
        link: () => ({ save: () => Effect.succeed({ status: 200, body }) }),
      });
      expect(outcome.error?.type).toBe("strait.protocol_error");
      expect(ran.get("b")).toBe(0);
    }
  });
});

describe("waits that resolve while the call runs", () => {
  /** A branch that sleeps an hour, beside one that saves a step. */
  const flow = defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
    step.all("both", {
      nap: async (branch) => {
        await branch.sleep("nap", "1h");
        return "woke";
      },
      work: async (branch) => {
        await sleep(20);
        return branch.run("work", () => "worked");
      },
    })
  );

  /** The save of `work` answers that more waits resolved than fit, and the nap is one of them. */
  const answersMore = (
    drive: Drive,
    steps: (query: {
      readonly seen?: number;
    }) => Effect.Effect<Wire.StepsPage, LinkError>
  ) =>
    callWith(drive, flow, {
      link: (link) => ({
        steps,
        save: (body) =>
          link.save(body).pipe(
            Effect.map((saved) => {
              if (!body.includes('"work"')) {
                return saved;
              }
              drive.strait.resolveWait("nap");
              return {
                ...saved,
                body: JSON.stringify({ ...JSON.parse(saved.body), more: true }),
              };
            })
          ),
      }),
    });

  test("the rest is read page after page, and the call goes on in the same call", async () => {
    const drive = new Drive();
    const asked: unknown[] = [];
    const { outcome } = await answersMore(drive, (query) => {
      asked.push(query);
      return Effect.succeed(
        asked.length === 1
          ? { steps: [], seen: 1, more: true }
          : {
              steps: drive.strait.journal().filter((row) => row.name === "nap"),
              seen: 2,
            }
      );
    });
    expect(outcome).toMatchObject({
      outcome: "completed",
      output: { nap: "woke", work: "worked" },
    });
    expect(asked).toEqual([{ seen: 0 }, { seen: 1 }]);
  });

  test("pages that do not move on end the call, so it cannot loop", async () => {
    const { outcome } = await answersMore(new Drive(), () =>
      Effect.succeed({ steps: [], seen: 0, more: true })
    );
    expect(outcome.error?.type).toBe("strait.protocol_error");
    expect(outcome.error?.message).toContain("did not move on");
  });

  test("a page that cannot be read stops the call, and Strait sends it again", async () => {
    const { outcome } = await answersMore(new Drive(), () =>
      Effect.fail(new LinkError({ message: "gone" }))
    );
    expect(outcome.outcome).toBe("stopped");
  });
});

describe("telemetry", () => {
  const event = { kind: "call_ended", outcome: "completed", met: 1 } as const;

  test("a call reports each step that ran and was saved, then its end", async () => {
    const { events } = await callWith(
      new Drive(),
      defineWorkflow({ name: "flow" }, (_input: unknown, step) =>
        step.run("a", () => 1)
      ),
      {}
    );
    expect(events).toEqual([
      { kind: "step_ran", name: "a", branch: "", attempt: 1 },
      { kind: "step_saved", name: "a", branch: "", state: "completed" },
      { kind: "call_ended", outcome: "completed", met: 1 },
    ]);
  });

  test("the log layer writes an event at debug level, and the default writes nothing", async () => {
    const lines: { level: string; message: unknown }[] = [];
    const logger = Logger.make(({ logLevel, message }) => {
      lines.push({ level: logLevel, message });
    });
    const emit = Effect.gen(function* () {
      const telemetry = yield* Telemetry;
      yield* telemetry.emit(event);
    }).pipe(
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Debug")
    );
    await Effect.runPromise(emit);
    expect(lines).toEqual([]);
    await Effect.runPromise(emit.pipe(Effect.provide(TelemetryLog)));
    expect(lines).toEqual([
      { level: "Debug", message: ["strait.workflow", event] },
    ]);
  });
});
