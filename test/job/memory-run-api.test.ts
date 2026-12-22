import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { straitError } from "../../src/client/errors";
import { RunId } from "../../src/client/ids";
import type { MemoryRunApiOptions } from "../../src/job/run-api";
import { makeMemoryRunApi } from "../../src/job/run-api";

const make = (options?: MemoryRunApiOptions) =>
  Effect.runPromise(makeMemoryRunApi(options));
const run = Effect.runPromise;

describe("makeMemoryRunApi", () => {
  test("run data keeps the last value of a key until it is deleted", async () => {
    const { api } = await make({ runId: RunId("run_mine") });
    expect(await run(api.getData("step"))).toEqual(Option.none());
    await run(api.setData("step", 1));
    await run(api.setData("step", { n: 2 }));
    await run(api.setData("other", null));
    expect(Option.getOrThrow(await run(api.getData("step")))).toMatchObject({
      run_id: "run_mine",
      state_key: "step",
      value: { n: 2 },
    });
    expect((await run(api.listData)).map((row) => row.state_key)).toEqual([
      "step",
      "other",
    ]);
    await run(api.deleteData("step"));
    expect(await run(api.getData("step"))).toEqual(Option.none());
    // A key that holds null is there: null is a value.
    expect(Option.getOrThrow(await run(api.getData("other"))).value).toBeNull();
  });

  test("job memory is kept apart from run data", async () => {
    const { api } = await make();
    await run(api.setMemory("cursor", "abc", 60));
    expect(await run(api.getData("cursor"))).toEqual(Option.none());
    expect(Option.getOrThrow(await run(api.getMemory("cursor")))).toMatchObject(
      { memory_key: "cursor", value: "abc" }
    );
    expect((await run(api.listMemory)).map((row) => row.value)).toEqual([
      "abc",
    ]);
    await run(api.deleteMemory("cursor"));
    expect(await run(api.getMemory("cursor"))).toEqual(Option.none());
    expect(await run(api.listMemory)).toEqual([]);
  });

  test("checkpoints are numbered from 1", async () => {
    const { api } = await make();
    const first = await run(api.checkpoint({ state: { at: 1 } }));
    const second = await run(api.checkpoint({ state: { at: 2 } }));
    expect([first.sequence, second.sequence]).toEqual([1, 2]);
    expect(second.state).toEqual({ at: 2 });
  });

  test("records every call in order with what it was given", async () => {
    const { api, calls } = await make();
    await run(api.heartbeat);
    await run(api.progress({ percent: 10 } as never));
    await run(api.setMemory("k", 1, 5));
    await run(api.complete({ ok: true } as never));
    expect(await run(calls)).toEqual([
      { name: "heartbeat", input: undefined },
      { name: "progress", input: { percent: 10 } },
      { name: "setMemory", input: { key: "k", value: 1, ttlSecs: 5 } },
      { name: "complete", input: { ok: true } },
    ]);
  });

  test("failWith fails the calls it names: they are recorded and change nothing", async () => {
    const lost = straitError("claim_lost", "Another attempt holds the run");
    const { api, calls } = await make({
      failWith: (call) => (call.name === "setData" ? lost : undefined),
    });
    expect(await run(Effect.flip(api.setData("k", 1)))).toBe(lost);
    expect(await run(api.getData("k"))).toEqual(Option.none());
    expect((await run(calls)).map((call) => call.name)).toEqual([
      "setData",
      "getData",
    ]);
  });

  test("a spawned run names its parent, and continue says it is not supported in memory", async () => {
    const { api } = await make({ runId: RunId("run_parent") });
    const child = await run(api.spawn({ job_slug: "resize" } as never));
    expect(child).toMatchObject({
      parent_run_id: "run_parent",
      status: "queued",
    });
    const error = await run(Effect.flip(api.continue({} as never)));
    expect(error.code).toBe("not_supported_for_kind");
  });
});
