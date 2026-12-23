import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { straitError } from "../../src/client/errors";
import { toSchemaAdapter } from "../../src/job/schema";
import { keepThrown, readThrown, thrownText } from "../../src/log/thrown";
import { WorkflowFailure } from "../../src/workflow/errors";
import { Thrown } from "../../src/workflow/thrown";
import { rejection } from "../client/flavors";

describe("a thrown value that is no Error is readable", () => {
  const cyclic: { self?: unknown; name: string } = { name: "loop" };
  cyclic.self = cyclic;
  const values: readonly (readonly [string, unknown, string])[] = [
    ["a string", "no paper", "no paper"],
    ["an object", { code: 7, why: "paper" }, "paper"],
    ["a cycle", cyclic, "loop"],
    ["undefined", undefined, "undefined"],
    ["null", null, "null"],
    ["a big number", 12n, "12"],
    ["a map", new Map([["key", "paper"]]), "paper"],
    ["a response", new Response("x", { status: 502 }), "status 502"],
  ];
  for (const [what, value, part] of values) {
    test(what, () => {
      expect(thrownText(value)).toContain(part);
      expect(readThrown(value).message).toBe(thrownText(value));
      expect(thrownText(value)).not.toContain("[object");
    });
  }
  test("one whose getter throws", () => {
    const bad = {
      get message(): string {
        throw new Error("no");
      },
    };
    expect(typeof readThrown(bad).message).toBe("string");
  });
  test("a very large one is cut", () => {
    expect(thrownText({ a: "x".repeat(1e5) }).length).toBeLessThan(2100);
  });
});

describe("an Error", () => {
  test("has its message, code and frames, and not the message twice", () => {
    const error = Object.assign(new Error("no\n    at paper"), {
      code: "E_PAPER",
    });
    const read = readThrown(error);
    expect(read).toMatchObject({ code: "E_PAPER", message: error.message });
    expect(read.stack).toContain("thrown.test.ts");
    expect(read.stack).not.toContain("at paper");
  });
  test("has the errors that caused it", () => {
    const error = new Error("outer", { cause: new Error("inner") });
    expect(readThrown(error).stack).toContain("caused by: inner");
  });
  test("one without a message says its name", () => {
    const nameless = (error: Error) => Object.assign(error, { message: "" });
    expect(readThrown(nameless(new TypeError("x"))).message).toBe("TypeError");
    expect(
      readThrown(
        nameless(new AggregateError([new Error("a"), new Error("b")], "x"))
      ).message
    ).toBe("AggregateError: a; b");
  });
  test("a failure of the core has the stack of what was thrown", () => {
    const thrown = new Error("no paper");
    const failure = new WorkflowFailure({ type: "paper", message: "no paper" });
    expect(readThrown(failure).stack).toBe("");
    const read = readThrown(keepThrown(failure, thrown));
    expect(read.code).toBe("paper");
    expect(read.stack).toContain("thrown.test.ts");
    expect(readThrown(new Thrown({ thrown })).stack).toBe(read.stack);
  });
});

describe("the error of a schema says where, and never the value", () => {
  const VALUE = "refused-value";
  test("an input of a job", async () => {
    const adapter = toSchemaAdapter(
      Schema.Struct({ card: Schema.Struct({ count: Schema.Number }) })
    );
    const error = await rejection(adapter.parse({ card: { count: VALUE } }));
    const { message, stack } = readThrown(error);
    expect(message).toContain("count");
    expect(`${message}${stack}`).not.toContain(VALUE);
  });
  test("an error of Effect Schema", () => {
    const error = Effect.runSync(
      Schema.decodeUnknownEffect(Schema.Struct({ count: Schema.Number }))({
        count: VALUE,
      }).pipe(Effect.flip)
    );
    const { message, stack } = readThrown(error);
    expect(message).toContain("count");
    expect(`${message}${stack}`).not.toContain(VALUE);
  });
  test("issues of another library", () => {
    const issues = [{ path: ["a", 0], message: `got ${VALUE}`, code: "type" }];
    const error = Object.assign(new Error(JSON.stringify(issues)), { issues });
    expect(readThrown(error)).toMatchObject({
      message: "A value does not match its schema at a.0 (type)",
    });
  });
  test("an error of the client stays as it is", () => {
    const error = straitError("not_found", "The run is not there");
    expect(readThrown(error).message).toBe(error.message);
    expect(readThrown(error).code).toBe("not_found");
  });
});
