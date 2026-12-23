/** What `serve()` answers to a workflow call it must not run, and what a call does with a journal in pages. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { serve } from "../../src/serve";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import { LinkError } from "../../src/workflow/ports/link-error";
import type * as Wire from "../../src/workflow/protocol/wire";
import { signV1 } from "../serve/harness";
import { Counter } from "./counter";
import { baseCall, Drive, WORKFLOW_SECRET } from "./drive";
import { STRAIT_API } from "./http-strait";
import { callWith } from "./with-link";

const KEY = "0123456789abcdef0123456789abcdef";
const row = (name: string, result: number): Wire.Row => ({
  name,
  type: "run",
  state: "completed",
  attempt: 1,
  result,
});

describe("serve() and a workflow call it must not run", () => {
  const counted = () => {
    const ran = new Counter();
    const handler = serve({
      workflows: [
        defineWorkflow({ slug: "flow" }, () => {
          ran.add("flow");
          return 1;
        }),
      ],
      signingSecret: WORKFLOW_SECRET,
      apiUrl: STRAIT_API,
      codeVersion: baseCall.code_version,
    });
    return { ran, handler };
  };

  /** A signed call with any body and other headers. */
  const signed = async (
    body: string | Uint8Array,
    headers: Record<string, string> = {}
  ): Promise<Request> => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    return new Request("https://app.example.com/api/strait", {
      method: "POST",
      headers: {
        "content-type": "application/vnd.strait.workflow-call+json",
        "x-run-id": baseCall.run_id,
        "x-strait-timestamp": timestamp,
        "x-strait-signature": await signV1(
          WORKFLOW_SECRET,
          timestamp,
          baseCall.run_id,
          body
        ),
        "x-run-token": "token",
        "strait-idempotency-key": baseCall.idempotency_key,
        ...headers,
      },
      body: body as BodyInit,
    });
  };
  const call = (over: object = {}): string =>
    JSON.stringify({ ...baseCall, journal: [], steps: 0, ...over });

  test("the same claim of a run twice is duplicate_call and runs once; the next claim runs", async () => {
    const { ran, handler } = counted();
    expect((await handler(await signed(call({ claim: 1 })))).status).toBe(200);
    const again = await handler(await signed(call({ claim: 1 })));
    expect(again.status).toBe(409);
    expect(again.headers.get("strait-refusal")).toBe("duplicate_call");
    expect(ran.get("flow")).toBe(1);
    expect((await handler(await signed(call({ claim: 2 })))).status).toBe(200);
    expect(ran.get("flow")).toBe(2);
  });

  const refused: readonly (readonly [
    string,
    string | Uint8Array,
    Record<string, string>,
    number,
    string,
  ])[] = [
    [
      "bytes that are not UTF-8",
      Uint8Array.from([0x7b, 0xff, 0x7d]),
      {},
      400,
      "invalid_call",
    ],
    ["text that is not JSON", "{", {}, 400, "invalid_call"],
    [
      "a call with a wrong field",
      call({ claim: "one" }),
      {},
      400,
      "invalid_call",
    ],
    [
      "a call for another run than its header",
      call({ run_id: "run_01h455vb4pex5vsknk084sn05b" }),
      {},
      401,
      "invalid_signature",
    ],
    [
      "a newer protocol",
      call({ protocol: "9.0" }),
      {},
      400,
      "protocol_unsupported",
    ],
    [
      "a workflow it does not serve",
      call({ workflow: "other" }),
      {},
      404,
      "unknown_workflow",
    ],
    [
      "a bad signature",
      call(),
      { "x-strait-signature": `v1=${"0".repeat(64)}` },
      401,
      "invalid_signature",
    ],
  ];
  for (const [what, body, headers, status, refusal] of refused) {
    test(`${what} is ${status} ${refusal} and no code runs`, async () => {
      const { ran, handler } = counted();
      const response = await handler(await signed(body, headers));
      expect(response.status).toBe(status);
      expect(response.headers.get("strait-refusal")).toBe(refusal);
      expect(ran.get("flow")).toBe(0);
    });
  }

  test("a refused call does not use its claim: the call that is right runs after it", async () => {
    const { ran, handler } = counted();
    await handler(await signed(call({ claim: 5, workflow: "other" })));
    expect((await handler(await signed(call({ claim: 5 })))).status).toBe(200);
    expect(ran.get("flow")).toBe(1);
  });
});

describe("a journal in pages", () => {
  const flow = (ran: Counter) =>
    defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
      const one = await step.run("one", () => {
        ran.add("one");
        return -1;
      });
      const two = await step.run("two", () => {
        ran.add("two");
        return -2;
      });
      return one + two;
    });

  test("the pages are read before the code starts, so no saved step runs again", async () => {
    const drive = new Drive();
    const ran = new Counter();
    const asked: unknown[] = [];
    const { outcome } = await callWith(
      drive,
      flow(ran),
      {
        link: () => ({
          steps: (query) => {
            asked.push(query);
            return Effect.succeed({ steps: [row("two", 2)] });
          },
        }),
      },
      { journal: [row("one", 1)], next: KEY, steps: 2 }
    );
    expect(outcome).toMatchObject({ outcome: "completed", output: 3, met: 2 });
    expect(asked).toEqual([{ after: KEY }]);
    expect(ran.get("one") + ran.get("two")).toBe(0);
  });

  test("a page that cannot be read stops the call before any code runs", async () => {
    const ran = new Counter();
    const { outcome } = await callWith(
      new Drive(),
      flow(ran),
      {
        link: () => ({
          steps: () => Effect.fail(new LinkError({ message: "gone" })),
        }),
      },
      { journal: [row("one", 1)], next: KEY, steps: 2 }
    );
    expect(outcome.outcome).toBe("stopped");
    expect(ran.get("one") + ran.get("two")).toBe(0);
  });

  test("a cleanup call reads the rest of the ended run with of=parent", async () => {
    const asked: unknown[] = [];
    const undone: string[] = [];
    const drive = new Drive();
    const deferRow = (name: string, order: number): Wire.Row =>
      ({ name, type: "defer", state: "completed", order }) as Wire.Row;
    const { outcome } = await callWith(
      drive,
      defineWorkflow({ slug: "flow" }, async (_input: unknown, step) => {
        await step.defer("a", () => undone.push("a"));
        await step.defer("b", () => undone.push("b"));
      }),
      {
        link: () => ({
          steps: (query) => {
            asked.push(query);
            return Effect.succeed({ steps: [deferRow("b", 2)] });
          },
        }),
      },
      {
        cleanup: {
          run_id: baseCall.run_id,
          journal: [deferRow("a", 1)],
          next: KEY,
          steps: 2,
          status: "completed",
        } as unknown as NonNullable<Wire.Call["cleanup"]>,
      }
    );
    expect(outcome.outcome).toBe("completed");
    expect(asked).toEqual([{ after: KEY, of: "parent" }]);
    expect(undone).toEqual(["b", "a"]);
  });

  test("an input by reference that is gone fails the run with strait.value_unavailable", async () => {
    const ran = new Counter();
    const outcome = await new Drive().call(flow(ran), {
      input: undefined,
      input_ref: { key: "values/gone", size: 3, sha256: "0".repeat(64) },
    } as Partial<Wire.Call>);
    expect(outcome.error?.type).toBe("strait.value_unavailable");
    expect(ran.get("one")).toBe(0);
  });
});

describe("the size of an error", () => {
  const thrown = async (error: () => Error) => {
    const drive = new Drive();
    await drive.call(
      defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
        step.run("a", () => {
          throw error();
        })
      )
    );
    return drive.requests()[0]?.steps[0]?.error;
  };

  test("a message over 64 KiB is cut between characters and says so", async () => {
    const saved = await thrown(
      () => new WorkflowError("\u20ac".repeat(40_000), { retry: false })
    );
    const bytes = new TextEncoder().encode(saved?.message).length;
    expect(saved?.cut).toBe(true);
    expect(bytes).toBeLessThanOrEqual(65_536);
    expect(bytes).toBeGreaterThan(65_530);
    expect(saved?.message).toMatch(ONLY_EUROS);
  });

  test("data that is too large is left out, and the message stays whole", async () => {
    const saved = await thrown(
      () =>
        new WorkflowError("too much", {
          type: "big",
          data: { text: "x".repeat(70_000) },
          retry: false,
        })
    );
    expect(saved).toEqual({
      type: "big",
      message: "too much",
      retry: false,
      cut: true,
    });
  });
});

const ONLY_EUROS = /^\u20ac+$/u;

describe("a result that is not JSON", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let deep: unknown = 1;
  for (let i = 0; i < 2000; i += 1) {
    deep = [deep];
  }
  const cases: readonly (readonly [string, unknown, string])[] = [
    ["a Set", { s: new Set() }, "a Set"],
    ["a promise", { p: Promise.resolve(1) }, "await it first"],
    ["bytes", new Uint8Array(2), "encode it as a string"],
    ["a symbol", Symbol("s"), "a symbol"],
    ["a function in a list", [() => 1], "a function"],
    ["a lone surrogate", "\ud800x", "lone surrogate"],
    ["a cycle", cycle, "a cycle"],
    ["a value that nests too deep", deep, "nests deeper than"],
    [
      "a toJSON that throws",
      {
        toJSON: () => {
          throw new Error("no");
        },
      },
      "toJSON threw: no",
    ],
  ];
  for (const [what, value, reason] of cases) {
    test(`${what} fails the step with the reason`, async () => {
      const outcome = await new Drive().call(
        defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
          step.run("a", () => value)
        )
      );
      expect(outcome.error?.type).toBe("strait.not_json");
      expect(outcome.error?.message).toContain(reason);
    });
  }

  test("the same object twice is not a cycle, and a pair of surrogates is a character", async () => {
    const shared = { n: 1 };
    const outcome = await new Drive().call(
      defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
        step.run("a", () => ({ a: shared, b: shared, c: "\u{1f600}" }))
      )
    );
    expect(outcome.output).toEqual({ a: shared, b: shared, c: "\u{1f600}" });
  });
});
