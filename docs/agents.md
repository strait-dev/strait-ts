# Agents

An agent is a workflow that asks a model what to do, does it, and asks again until the model has an answer. The workflow
keeps the conversation over a crash or a deploy, and it can wait days for a person at no cost. Each turn of the model is
a job, since the text, the logs and the cost of a model call belong to a job.

This agent streams its answer, asks for a refund with a tool, and waits for a person before the refund goes out:

```ts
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
```

A person answers with the event. The id of the tool call is in its key, so an answer fits one refund only:

```ts fragment
await strait.sendEvent(answered({ callId: "call_1" }), { approved: true });
```

- **The turn streams.** `withStrait` sends the text of a streamed answer as chunks of the run, logs the token usage, and
  logs each tool call by its name and the size of its input. The whole input is logged only with `logToolInputs: true`:
  it may hold personal data. A cost is reported when `costMicrousd` says what the tokens cost.
- **The text is in the run of the turn.** `step.invoke` starts a run for each turn, and its chunks, logs and cost are on
  that run, not on the run of the workflow. A turn that is tried again streams its text again, on the same run.
- **The refund is a step.** `step.run` saves its result, so a crash after it does not refund twice. Give
  `idempotencyKey` to the payment provider: it is the same in every try. A tool with an `execute` runs inside the turn
  and runs again when the turn does, so keep that for tools that only read.
- **The messages have their types.** `modelMessageSchema` of the AI SDK is the schema of the input and the output of the
  turn, so the messages need no cast. They are sent as JSON: give an image or a file as a URL or as base64 text.

## What a step cannot send

A step of a workflow has no `chunk`, no `log` and no `reportCost`. Strait takes these from a run of a job: the token of
a workflow call opens only the routes of its steps and its large values. Put a model call that streams in a job, as
above. A short one whose text nobody follows can be a `step.run`.

## Test it

`testWorkflow` runs the workflow, and `testJob` runs a turn and gives what it streamed and logged. Put a fake model in
the place of the real one, such as `MockLanguageModelV4` from `ai/test`: a test never needs a paid model.

```ts fragment
const run = testWorkflow(support, { input: { question: "I want my money back for ord_1." } });
await run.drive();
const first = await testJob(turn, { messages: [{ role: "user", content: "I want my money back for ord_1." }] });
if (first.status === "completed") {
  await run.resolveInvoke("turn", turn, { output: first.output });
  await run.sendEvent(answered({ callId: "call_1" }), { approved: true });
}
```

## See also

- [`workflows.md`](./workflows.md): the steps and their rules.
- [`testing.md`](./testing.md): the test helpers.
