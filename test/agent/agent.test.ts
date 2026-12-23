/**
 * The agent of `docs/agents.md`: a loop that streams, calls a tool and waits for a person. The model is a fake one, in
 * the place of the package of the provider.
 */
import { afterAll, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

const START: LanguageModelV4StreamPart = { type: "stream-start", warnings: [] };
const finish = (unified: "stop" | "tool-calls"): LanguageModelV4StreamPart => ({
  type: "finish",
  finishReason: { unified, raw: unified },
  usage,
});
const ASKS: LanguageModelV4StreamPart[] = [
  START,
  {
    type: "tool-call",
    toolCallId: "call_1",
    toolName: "refund",
    input: '{"orderId":"ord_1","amount":30}',
  },
  finish("tool-calls"),
];
const ANSWERS: LanguageModelV4StreamPart[] = [
  START,
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: "It is " },
  { type: "text-delta", id: "1", delta: "done." },
  { type: "text-end", id: "1" },
  finish("stop"),
];

/** Asks for a refund first, and answers once it has the result of the tool. */
const model = new MockLanguageModelV4({
  doStream: async ({ prompt }) => ({
    stream: convertArrayToReadableStream(
      prompt.at(-1)?.role === "tool" ? ANSWERS : ASKS
    ),
  }),
});
mock.module("@ai-sdk/openai", () => ({ openai: () => model }));
const { answered, support, turn } = await import("./agent");
afterAll(() => mock.restore());

const question = "I want my money back for ord_1.";
const asked = [{ role: "user" as const, content: question }];

const CAST = /\bas (?!it\b)|\bany\b|@ts-/u;

/** Runs the first turn of the agent, up to its wait for a person. */
const untilApproval = async () => {
  const run = testWorkflow(support, { input: { question } });
  await run.drive();
  const first = await testJob(turn, { messages: asked });
  if (first.status !== "completed") {
    throw new Error("the turn did not complete");
  }
  const outcome = await run.resolveInvoke("turn", turn, {
    output: first.output,
  });
  return { run, first, outcome };
};

describe("the agent of docs/agents.md", () => {
  test("a refund waits for a person, and then the model answers", async () => {
    const { first, outcome, run } = await untilApproval();
    expect(first.output.refunds).toEqual([
      { callId: "call_1", refund: { orderId: "ord_1", amount: 30 } },
    ]);
    expect(first.logs.map(({ message }) => message)).toEqual([
      "tool call refund",
      "model usage",
    ]);
    // The name and the size only.
    expect(first.logs[0]?.data).toEqual({ toolName: "refund", inputBytes: 31 });
    expect(outcome).toMatchObject({
      status: "waiting",
      waits: [{ kind: "event", event: "refund.call_1.answered" }],
    });

    const next = await run.sendEvent(answered({ callId: "call_1" }), {
      approved: true,
    });
    const [wait] = next.waits;
    const input = wait?.kind === "invoke" ? wait.input : undefined;
    expect(input).toMatchObject({
      messages: [
        { role: "user" },
        { role: "assistant" },
        {
          role: "tool",
          content: [
            { output: { value: expect.stringContaining("Refunded 30") } },
          ],
        },
      ],
    });
    const second = await testJob(turn, input as never);
    expect(second).toMatchObject({
      status: "completed",
      streamed: "It is done.",
    });
    if (second.status !== "completed") {
      return;
    }
    expect(
      await run.resolveInvoke("turn", turn, { output: second.output })
    ).toMatchObject({ status: "completed", output: { answer: "It is done." } });
  });

  test("no answer in seven days refuses the refund", async () => {
    const { run } = await untilApproval();
    const { waits } = await run.advance("7d");
    expect(JSON.stringify(waits)).toContain("A person refused this refund.");
    expect(run.journal().some(({ name }) => name === "refund")).toBe(false);
  });

  test("the docs show this file, in less than 60 lines and without a cast", () => {
    const read = (path: string) =>
      readFileSync(join(import.meta.dir, path), "utf8");
    const code = read("agent.ts")
      .split("\n")
      .filter((line) => !line.startsWith("// biome-ignore-all"))
      .join("\n");
    expect(read("../../docs/agents.md")).toContain(`\`\`\`ts\n${code}\`\`\``);
    expect(code.split("\n").length).toBeLessThan(60);
    expect(code).not.toMatch(CAST);
  });
});
