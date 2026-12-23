/** The one parser of durations of the SDK. */
import { describe, expect, test } from "bun:test";
import type { DurationRange } from "../src/duration";
import { durationToMs, readDuration } from "../src/duration";

describe("durationToMs", () => {
  test.each([
    [0, 0],
    [1500, 1500],
    ["250ms", 250],
    ["1.5s", 1500],
    ["30s", 30_000],
    ["5m", 300_000],
    ["2h", 7_200_000],
    ["7d", 604_800_000],
  ])("%p is %d ms", (value, ms) => {
    expect(durationToMs(value)).toBe(ms);
  });

  test.each([
    "",
    "30",
    "s",
    "-1s",
    "1e3s",
    " 1s",
    "1 s",
    "1S",
    "3 days",
    "1s\n",
    ".5s",
    null,
    undefined,
    {},
    30n,
  ])("%p is no duration", (value) => {
    expect(durationToMs(value)).toBeUndefined();
  });
});

describe("readDuration", () => {
  const problem = (value: unknown, range?: DurationRange) => {
    const read = readDuration("timeout", value, range);
    return typeof read === "number" ? read : `${read.what}. ${read.fix}`;
  };

  test("gives whole milliseconds, and takes both ends of a range", () => {
    expect(readDuration("timeout", "0.0015s")).toBe(2);
    expect(readDuration("timeout", "1s", { least: 1000, most: 2000 })).toBe(
      1000
    );
    expect(readDuration("timeout", "2s", { least: 1000, most: 2000 })).toBe(
      2000
    );
  });

  test("names the option and the form, and never repeats a text", () => {
    const text = problem("sk_live_wrong_place");
    expect(text).toContain("timeout is not a duration");
    expect(text).toContain('such as "30s"');
    expect(text).not.toContain("sk_live");
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "refuses the number %p",
    (value) => {
      expect(problem(value)).toContain(
        `timeout is ${value} ms. Pass timeout as a duration of 0ms or more`
      );
    }
  );

  test("says the range in the largest units", () => {
    expect(problem("2d", { least: 1000, most: 86_400_000 })).toContain(
      "timeout is 172800000 ms. Pass timeout as a duration from 1s to 1d"
    );
  });
});
