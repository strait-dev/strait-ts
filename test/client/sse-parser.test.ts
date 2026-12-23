/**
 * The parser of server-sent events, by the rules of the HTML standard. The client and `@strait/react` share it.
 */
import { expect, test } from "bun:test";
import type { SseEvent } from "../../src/client/sse-parser";
import { makeSseParser } from "../../src/client/sse-parser";

const read = (...pieces: readonly string[]): readonly SseEvent[] => {
  const parse = makeSseParser();
  return pieces.flatMap((piece) => parse(piece));
};
const data = (...pieces: readonly string[]) =>
  read(...pieces).map((event) => event.data);

test("the examples of the standard", () => {
  expect(data("data: YHOO\ndata: +2\ndata: 10\n\n")).toEqual(["YHOO\n+2\n10"]);
  expect(
    data(
      ": test stream\n\ndata: first event\nid: 1\n\ndata:second event\nid\n\ndata:  third event\n\n"
    )
  ).toEqual(["first event", "second event", " third event"]);
  expect(data("data\n\ndata\ndata\n\ndata:")).toEqual(["", "\n"]);
  expect(data("data:test\n\ndata: test\n\n")).toEqual(["test", "test"]);
});

test("a line ends with LF, CR or CRLF, and a stream cut anywhere gives the same events", () => {
  for (const end of ["\n", "\r", "\r\n"]) {
    const text = [
      "event: log",
      "data: a",
      "data: b",
      "",
      "data: c",
      "",
      "",
    ].join(end);
    const whole = [
      { event: "log", data: "a\nb" },
      { event: undefined, data: "c" },
    ];
    expect(read(text)).toEqual(whole);
    expect(read(...text)).toEqual(whole);
    for (let cut = 0; cut <= text.length; cut += 1) {
      expect(read(text.slice(0, cut), "", text.slice(cut))).toEqual(whole);
    }
  }
});

test("a name belongs to one event, and a name alone is no event", () => {
  expect(read("event: a\n\ndata: 1\n\nevent: b\ndata: 2\n\n")).toEqual([
    { event: undefined, data: "1" },
    { event: "b", data: "2" },
  ]);
});

test("comments, unknown fields, and an event that is not finished are left out", () => {
  expect(data(":data: x\nDATA: x\n data: x\nretry: 1\ndata: y")).toEqual([]);
});
