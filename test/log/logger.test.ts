import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { sleep } from "bun";
import type { LogEntry, LoggerOption } from "../../src/log/logger";
import { makeLog } from "../../src/log/logger";

const ENTRY: LogEntry = {
  level: "error",
  event: "attempt_failed",
  message: "no \u001b[31mpaper",
  runId: "run_1",
  slug: "print",
  attempt: 2,
  code: "paper",
  stack: "    at print (job.ts:1:1)",
};

const spies: { mockRestore: () => void }[] = [];
const terminal = { out: process.stdout.isTTY, err: process.stderr.isTTY };
const setTerminal = (out: boolean, err: boolean) => {
  Object.defineProperty(process.stdout, "isTTY", {
    value: out,
    configurable: true,
  });
  Object.defineProperty(process.stderr, "isTTY", {
    value: err,
    configurable: true,
  });
};
afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
  setTerminal(terminal.out, terminal.err);
});

const printed = (
  option: LoggerOption | undefined,
  entry: LogEntry,
  isTerminal = false
) => {
  const lines: string[] = [];
  setTerminal(isTerminal, isTerminal);
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    spies.push(
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(`${method}: ${args.map(String).join(" ")}`);
      })
    );
  }
  makeLog(option, () => ["the-secret"])(entry);
  return lines;
};

describe("the console", () => {
  test("gets one JSON object per line when it is no terminal", () => {
    const [line = "", ...more] = printed(undefined, ENTRY);
    expect(more).toEqual([]);
    expect(line).not.toContain("\n");
    const { time, ...entry } = JSON.parse(line.slice("error: ".length));
    expect(entry).toEqual(ENTRY);
    expect(new Date(time).getTime()).toBeGreaterThan(0);
  });

  test("gets text on a terminal, with the facts and the stack, and no control characters", () => {
    expect(printed(undefined, ENTRY, true)).toEqual([
      "error: [strait] error: no [31mpaper (run run_1, attempt 2, code paper)\n    at print (job.ts:1:1)",
    ]);
  });

  test("gets warnings and errors on stderr, the rest on stdout", () => {
    const at = (level: LogEntry["level"]) =>
      printed("debug", { ...ENTRY, level })[0]?.split(":")[0];
    expect((["debug", "info", "warn", "error"] as const).map(at)).toEqual([
      "log",
      "log",
      "warn",
      "error",
    ]);
  });
});

describe("the option", () => {
  test("a level leaves out what is below it, and the default is info", () => {
    expect(printed("error", { ...ENTRY, level: "warn" })).toEqual([]);
    expect(printed(undefined, { ...ENTRY, level: "debug" })).toEqual([]);
    expect(printed("warn", { ...ENTRY, level: "warn" })).toHaveLength(1);
  });

  test("false is silence", () => {
    expect(printed(false, ENTRY)).toEqual([]);
  });

  test("a function gets every entry without the secrets, and the console nothing", () => {
    const got: LogEntry[] = [];
    const lines = printed((entry) => got.push(entry), {
      ...ENTRY,
      level: "debug",
      message: "see the-secret",
      stack: "    at the-secret",
      step: undefined,
    });
    expect(lines).toEqual([]);
    expect(got).toEqual([
      {
        ...ENTRY,
        level: "debug",
        message: "see [secret]",
        stack: "    at [secret]",
      },
    ]);
  });

  test("a function that throws or rejects breaks nothing", async () => {
    makeLog(
      () => {
        throw new Error("no");
      },
      () => []
    )(ENTRY);
    makeLog((() => Promise.reject(new Error("no"))) as () => void, () => [])(
      ENTRY
    );
    await sleep(5);
  });
});
