// biome-ignore-all format: docs/agents.md shows this file, at its width
// biome-ignore-all lint/performance/noAwaitInLoops: an agent takes one turn after the other
import { openai } from "@ai-sdk/openai";
import { defineEvent, defineJob, defineWorkflow } from "@strait/ts";
import { withStrait } from "@strait/ts/ai";
import { modelMessageSchema, streamText, tool } from "ai";
import { z } from "zod";

const Messages = z.array(modelMessageSchema);
const Refund = z.object({ orderId: z.string(), amount: z.number() });

export const answered = defineEvent("refund.{callId}.answered", z.object({ approved: z.boolean() }));

// One turn of the model is a job, since a job can stream its text and keep its logs and its cost.
export const turn = defineJob(
  {
    slug: "support-turn",
    input: z.object({ messages: Messages }),
    output: z.object({
      messages: Messages,
      refunds: z.array(z.object({ callId: z.string(), refund: Refund })),
      text: z.string(),
    }),
  },
  async ({ messages }, ctx) => {
    const result = streamText({
      model: withStrait(openai("gpt-5"), ctx, { providerName: "openai" }),
      messages,
      tools: { refund: tool({ description: "Refunds an order.", inputSchema: Refund }) },
      abortSignal: ctx.signal,
    });
    const refunds = (await result.toolCalls).flatMap((call) =>
      call.dynamic ? [] : [{ callId: call.toolCallId, refund: call.input }]
    );
    const { messages: added } = await result.response;
    return { messages: [...messages, ...added], refunds, text: await result.text };
  }
);

export const support = defineWorkflow(
  { slug: "support", input: z.object({ question: z.string() }) },
  async ({ question }, step) => {
    let state = await step.invoke("turn", turn, { messages: [{ role: "user", content: question }] });
    while (state.refunds.length > 0) {
      const { messages } = state;
      for (const { callId, refund } of state.refunds) {
        const answer = await step.waitForEvent("approval", answered({ callId }), { timeout: "7d" });
        const value = answer?.approved
          ? await step.run("refund", ({ idempotencyKey }) => `Refunded ${refund.amount} (${idempotencyKey})`)
          : "A person refused this refund.";
        messages.push({
          role: "tool",
          content: [{ type: "tool-result", toolCallId: callId, toolName: "refund", output: { type: "text", value } }],
        });
      }
      state = await step.invoke("turn", turn, { messages });
    }
    return { answer: state.text };
  }
);
