/** The arguments of `evals/agents/run.ts`. `run.ts` itself is never imported or run here: it starts paid agents. */
import { describe, expect, test } from "bun:test";
import { readArgs } from "../evals/agents/args";

const TASKS = ["add-job", "worker"];
const read = (...args: readonly string[]) => readArgs(args, TASKS);

describe("the arguments of the agent gate", () => {
  test.each(["--help", "-h", "--yes --help", "--what --help"])(
    "%s prints help and starts nothing",
    (line) => {
      const asked = read(...line.split(" "));
      expect(asked.kind).toBe("help");
      expect(asked).toMatchObject({
        text: expect.stringContaining("add-job, worker"),
      });
    }
  );

  test.each([
    ["no confirmation", [], "starts 6 paid agents. Add --yes"],
    ["no confirmation for one task", ["add-job"], "starts 3 paid agents"],
    ["an unknown flag", ["--yes", "--dry-run"], "no flag --dry-run"],
    ["a flag with =", ["--yes", "--rounds=1"], "no flag --rounds=1"],
    ["an unknown task", ["--yes", "add-jobs"], 'no task "add-jobs"'],
    ["one unknown task of two", ["--yes", "worker", "x"], 'no task "x"'],
    ["rounds that are no number", ["--yes", "--rounds", "all"], "--rounds"],
    ["no rounds", ["--yes", "--rounds", "0"], "--rounds"],
    ["too many rounds", ["--yes", "--rounds", "100"], "--rounds"],
    ["a flag with no value", ["--yes", "--model"], "--model needs a value"],
    ["a flag as a value", ["--model", "--yes"], "--model needs a value"],
  ])("refuses %s", (_, args, text) => {
    const asked = read(...args);
    expect(asked.kind).toBe("refused");
    expect(asked).toMatchObject({ text: expect.stringContaining(text) });
    expect(asked).toMatchObject({
      text: expect.stringContaining("Nothing was started"),
    });
  });

  test("--yes starts what was asked for", () => {
    expect(read("--yes")).toEqual({
      kind: "run",
      keep: false,
      model: "opus",
      reference: false,
      rounds: 3,
      tarball: undefined,
      tasks: TASKS,
    });
    expect(
      read(
        "--yes",
        "--rounds",
        "1",
        "--model",
        "m",
        "--tarball",
        "a.tgz",
        "--keep",
        "worker"
      )
    ).toEqual({
      kind: "run",
      keep: true,
      model: "m",
      reference: false,
      rounds: 1,
      tarball: "a.tgz",
      tasks: ["worker"],
    });
  });

  test("the reference answers cost nothing, so they need no --yes", () => {
    expect(read("--reference")).toMatchObject({ kind: "run", reference: true });
  });
});
