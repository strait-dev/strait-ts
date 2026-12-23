/**
 * The retry policy, from the names a person writes to the bytes on the wire. A field that gets lost here changes how
 * a step of a customer is tried again, so each one is checked alone, for a step and for a registered workflow.
 */
import { describe, expect, test } from "bun:test";
import { createClient, defineWorkflow, register } from "../src/index";
import type { RetryPolicy } from "../src/retry";
import { retryBody } from "../src/retry";
import { testWorkflow } from "../src/testing/index";
import { Drive } from "./workflow/drive";
import { callWith } from "./workflow/with-link";

const FIELDS: readonly (readonly [RetryPolicy, string])[] = [
  [{ maxAttempts: 5 }, '{"max_attempts":5}'],
  [{ backoff: "linear" }, '{"backoff":"linear"}'],
  [{ initialDelay: "2s" }, '{"initial_delay_secs":2}'],
  [{ initialDelay: 0 }, '{"initial_delay_secs":0}'],
  [{ maxDelay: "5m" }, '{"max_delay_secs":300}'],
  [{ delays: ["1s", 10_000, "1.5s"] }, '{"delays_secs":[1,10,2]}'],
  [{ giveUpAfter: "1h" }, '{"give_up_after_secs":3600}'],
  [{ jitterPct: 0 }, '{"jitter_pct":0}'],
  [{ retryOn: ["crash", "job_error"] }, '{"retry_on":["crash","job_error"]}'],
  [
    {
      backoff: "custom",
      delays: ["30d"],
      giveUpAfter: "30d",
      initialDelay: "1s",
      jitterPct: 100,
      maxAttempts: 100,
      maxDelay: "30d",
      retryOn: ["unreachable", "system_error"],
    },
    '{"max_attempts":100,"backoff":"custom","initial_delay_secs":1,"max_delay_secs":2592000,"delays_secs":[2592000],"jitter_pct":100,"retry_on":["unreachable","system_error"],"give_up_after_secs":2592000}',
  ],
];

/** The bodies of the saves of one call whose step fails. */
const savedWith = async (retry: RetryPolicy): Promise<string> => {
  const bodies: string[] = [];
  await callWith(
    new Drive(),
    defineWorkflow({ slug: "flow" }, (_: unknown, step) =>
      step.run(
        "pay",
        () => {
          throw new Error("declined");
        },
        { retry }
      )
    ),
    {
      link: (link) => ({
        save: (body) => {
          bodies.push(body);
          return link.save(body);
        },
      }),
    }
  );
  return bodies.join("\n");
};

/** The body of the registration of a workflow. */
const registeredWith = async (retry: RetryPolicy): Promise<string> => {
  const bodies: string[] = [];
  const client = createClient({
    apiKey: "sk_test",
    apiUrl: "https://api.example.com",
    retry: { maxRetries: 0 },
    fetch: async (input, init) => {
      bodies.push(await new Request(input, init).text());
      return Response.json({}, { status: 400 });
    },
  });
  await register(client, {
    url: "https://app.example.com/api/strait",
    codeVersion: "v1",
    workflows: [{ slug: "flow", retry }],
  }).catch(() => undefined);
  return bodies.join("\n");
};

describe("each field on the wire", () => {
  test.each(FIELDS)("%j of a step", async (retry, wire) => {
    expect(await savedWith(retry)).toContain(`"retry":${wire}`);
  });

  test.each(FIELDS)("%j of a workflow", async (retry, wire) => {
    expect(await registeredWith(retry)).toContain(`"retry":${wire}`);
  });

  test("a field that is undefined is left out", async () => {
    expect(await savedWith({ maxAttempts: 2, maxDelay: undefined })).toContain(
      '"retry":{"max_attempts":2}'
    );
  });
});

describe("a policy that Strait would not follow", () => {
  test.each<readonly [object, string]>([
    [{ maxAttempts: 0 }, "retry.maxAttempts is not a whole number from 1"],
    [{ maxAttempts: 101 }, "retry.maxAttempts is not a whole number from 1"],
    [{ maxAttempts: 1.5 }, "retry.maxAttempts is not a whole number from 1"],
    [{ jitterPct: 101 }, "retry.jitterPct is not a whole number from 0"],
    [{ initialDelay: 10 }, "retry.initialDelay is 10 ms"],
    [{ initialDelay: "soon" }, "retry.initialDelay is not a duration"],
    [{ maxDelay: "31d" }, "retry.maxDelay is"],
    [{ giveUpAfter: -1 }, "retry.giveUpAfter is -1 ms"],
    [{ delays: ["1s", 0] }, "retry.delays[1] is 0 ms"],
    [{ delays: "1s" }, "retry.delays is not a list"],
    [
      { delays: Array.from({ length: 101 }, () => "1s") },
      "retry.delays is not a list",
    ],
  ])("%j is refused before anything is sent", async (retry, message) => {
    expect(retryBody(retry, "The step")).toHaveProperty(
      "what",
      expect.stringContaining(message)
    );
    expect(await registeredWith(retry)).toBe("");
  });

  test("a policy that is no object is refused", () => {
    const never: unknown = 5;
    expect(retryBody(never as RetryPolicy, "The step")).toHaveProperty(
      "what",
      "retry is not a retry policy"
    );
  });

  test("a step with one does not run and names the step", async () => {
    let ran = 0;
    const flow = defineWorkflow({ slug: "flow" }, (_: null, step) =>
      step.run(
        "pay",
        () => {
          ran += 1;
        },
        { retry: { initialDelay: 10 } }
      )
    );
    const { error } = await testWorkflow(flow, { input: null }).drive();
    expect(error).toMatchObject({ type: "strait.invalid_step" });
    expect(error?.message).toContain('In the step "pay", retry.initialDelay');
    expect(ran).toBe(0);
  });

  test("testWorkflow takes the policy of the workflow, and refuses a wrong one", async () => {
    const flow = defineWorkflow({ slug: "flow" }, (_: null, step) =>
      step.run("pay", () => {
        throw new Error("declined");
      })
    );
    const at = "2030-01-01T00:00:00.000Z";
    const run = (retry: RetryPolicy) =>
      testWorkflow(flow, { input: null, now: at, retry }).drive();
    expect((await run({ initialDelay: "1m" })).waits).toMatchObject([
      { kind: "retry", at: "2030-01-01T00:01:00.000Z" },
    ]);
    expect(() => run({ maxAttempts: 0 })).toThrow(
      "retry.maxAttempts is not a whole number from 1 to 100"
    );
  });
});
