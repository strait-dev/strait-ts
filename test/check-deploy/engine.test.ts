/**
 * The retrace against the engine it runs on: the cases of `replay.json`, and random programs changed at random. What a
 * real call of the run would say about its journal is the truth here.
 */
import { describe, expect, test } from "bun:test";
import replayFile from "../../contracts/protocol/workflow/v1/testdata/vectors/replay.json";
import type { JournalRow, RunVerdict } from "../../src/testing/index";
import { testWorkflow } from "../../src/testing/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { Drive } from "../workflow/drive";
import type { Flavor, Op, Ran } from "../workflow/interpret";
import { flowIn } from "../workflow/interpret";

const FLAVORS: readonly Flavor[] = ["promise", "effect"];

interface Entry {
  readonly branch?: string;
  readonly name: string;
  readonly type: string;
}

const opOf = ({ name, type }: Entry): Op =>
  type === "race"
    ? {
        op: "race",
        name,
        labels: ["eu"],
        branches: [[{ op: "return", value: 1 }]],
      }
    : { op: type, name, ms: 1000 };

/** The code of a vector: entries with a branch are the branches of one race, named by the first part of the path. */
const opsOf = (code: readonly Entry[]): readonly Op[] => {
  const inside = code.filter(({ branch }) => branch !== undefined);
  const plain = code.filter(({ branch }) => branch === undefined).map(opOf);
  if (inside.length === 0) {
    return plain;
  }
  const labels = [
    ...new Set(inside.map(({ branch }) => branch?.split(":")[2] ?? "")),
  ];
  const race: Op = {
    op: "race",
    name: inside[0]?.branch?.split(":")[0] ?? "",
    labels,
    branches: labels.map((label) =>
      inside.filter(({ branch }) => branch?.endsWith(`:${label}`)).map(opOf)
    ),
  };
  return [race, ...plain];
};

const retrace = async (
  flavor: Flavor,
  code: readonly Op[],
  journal: readonly Wire.Row[]
): Promise<RunVerdict> => {
  const ran: Ran = [];
  const verdict = await testWorkflow.fromRun(flowIn(flavor, code, ran), {
    input: null,
    journal: journal as readonly JournalRow[],
  });
  expect(ran).toEqual([]);
  return verdict;
};

describe.each(FLAVORS)("replay.json in the %s API", (flavor) => {
  test.each(replayFile.cases.map((each) => [each.name, each] as const))(
    "%s",
    async (_name, vector) => {
      const verdict = await retrace(
        flavor,
        opsOf(vector.code),
        vector.journal as readonly Wire.Row[]
      );
      expect(verdict.result).toBe(
        vector.want === "code_changed" ? "breaks" : "ok"
      );
    }
  );
});

/** Numbers that are the same in every run of the test. */
const numbers = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    // The minimal standard generator of Park and Miller.
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};

type Next = ReturnType<typeof numbers>;

const pick = <T>(next: Next, items: readonly T[]): T =>
  items[next(items.length)] as T;

const NAMES = ["a", "b", "c", "d"] as const;

/** A random program of every kind of step. */
const program = (next: Next, depth: number): readonly Op[] =>
  Array.from({ length: 1 + next(4) }, (): Op => {
    const name = pick(next, NAMES);
    const kinds = ["run", "run", "sleep", "event", "defer", "select", "fails"];
    const kind = pick(
      next,
      depth > 0 ? [...kinds, "all", "race", "patched"] : kinds
    );
    switch (kind) {
      case "sleep":
        return { op: "sleep", name, ms: next(2) * 1000 };
      case "event":
        return { op: "event", name, event: "paid" };
      case "select":
        return { op: "select", name, waits: { nap: { ms: 1000 } } };
      case "fails":
        return {
          op: "run",
          name,
          fail_tries: next(3),
          error: { type: "app.no", message: "no", retry: next(2) === 0 },
        };
      case "all":
      case "race":
        return {
          op: kind,
          name,
          labels: ["x", "y"],
          fail_fast: next(2) === 0,
          branches: [program(next, depth - 1), program(next, depth - 1)],
        };
      case "patched":
        return {
          op: "patched",
          id: `p-${name}`,
          // biome-ignore lint/suspicious/noThenProperty: the vectors name the branch so
          then: program(next, depth - 1),
          else: program(next, depth - 1),
        };
      default:
        return { op: kind, name, result: name };
    }
  });

/** The program with one step renamed, removed, added, moved or of another type, also inside a branch. */
const changed = (next: Next, code: readonly Op[]): readonly Op[] => {
  const at = next(code.length);
  const op = code[at];
  if (op === undefined) {
    return code;
  }
  if (op.branches !== undefined && next(2) === 0) {
    const inside = next(op.branches.length);
    const branches = op.branches.map((branch, index) =>
      index === inside ? changed(next, branch) : branch
    );
    return code.with(at, { ...op, branches });
  }
  switch (next(5)) {
    case 0:
      return code.with(at, { ...op, name: "renamed" });
    case 1:
      return code.toSpliced(at, 1);
    case 2:
      return code.toSpliced(at, 0, { op: "run", name: pick(next, NAMES) });
    case 3:
      return [...code.toSpliced(at, 1), op];
    default:
      return code.with(at, { op: "sleep", name: op.name ?? "p", ms: 1000 });
  }
};

/** What a real call of the run says about the journal, before it starts new work. */
const truth = async (
  flavor: Flavor,
  code: readonly Op[],
  journal: readonly Wire.Row[]
) => {
  const drive = new Drive({
    journal,
    // The first save ends the call: a save means that the journal fits.
    script: { errors: [{ request: 1, status: 410, code: "run_ended" }] },
  });
  const outcome = await drive.call(flowIn(flavor, code, []));
  if (outcome.outcome === "code_changed") {
    return "breaks";
  }
  return outcome.outcome === "failed" && drive.requests().length === 0
    ? "breaks"
    : "ok";
};

test("random programs changed at random get the verdict of a real call", async () => {
  const next = numbers(20_261_221);
  const rounds = Array.from({ length: 600 }, (_, round) => {
    const before = program(next, 2);
    return {
      round,
      flavor: pick(next, FLAVORS),
      calls: 1 + next(3),
      before,
      after: next(4) === 0 ? before : changed(next, before),
    };
  });
  // The rounds mostly wait for the next try of a step, so they run together.
  const verdicts = await Promise.all(
    rounds.map(async ({ after, before, calls, flavor, round }) => {
      const started = new Drive();
      for (let call = 0; call < calls; call += 1) {
        // biome-ignore lint/performance/noAwaitInLoops: the calls of a run come one after the other
        await started.call(flowIn(flavor, before, []));
      }
      const journal = started.strait.journal();
      const wanted = await truth(flavor, after, journal);
      const { result } = await retrace(flavor, after, journal);
      return { round, before, after, journal, wanted, result };
    })
  );
  expect(verdicts.filter(({ result, wanted }) => result !== wanted)).toEqual(
    []
  );
  const count = (result: string) =>
    verdicts.filter(({ wanted }) => wanted === result).length;
  // Both answers are common, so the test can fail in both directions.
  expect(count("ok")).toBeGreaterThan(100);
  expect(count("breaks")).toBeGreaterThan(100);
}, 60_000);
