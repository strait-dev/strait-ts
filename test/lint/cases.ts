/**
 * Code that both linters read: `wrong` is one report of the named rule on the marked line, `right` is none. The
 * parser of ESLint alone reads JavaScript, so the cases have no types.
 */
export type Rule = "await-step" | "no-clock-or-random";

const workflow = (body: string, step = "step") =>
  `import { defineWorkflow } from "@strait/ts";
export const flow = defineWorkflow({ slug: "a" }, async (input, ${step}) => {
${body}
});`;

export const wrong: readonly (readonly [string, Rule, string])[] = [
  ...[
    "Date.now()",
    "new Date()",
    "performance.now()",
    "Math.random()",
    "crypto.randomUUID()",
    "crypto.getRandomValues(input)",
  ].map(
    (value) =>
      [value, "no-clock-or-random", workflow(`return ${value};`)] as const
  ),
  [
    "a clock in a condition",
    "no-clock-or-random",
    workflow('if (Date.now() > input.at) await step.sleep("a", "1d");'),
  ],
  [
    "a clock as the time of a step",
    "no-clock-or-random",
    workflow(
      'await step.sleepUntil("a", new Date(Date.now() + 1000).toISOString());'
    ),
  ],
  [
    "a random value in a callback that runs at once",
    "no-clock-or-random",
    workflow("return input.map(() => Math.random());"),
  ],
  [
    "a clock in a branch",
    "no-clock-or-random",
    workflow(
      'await step.all("a", { b: async (s) => { const at = Date.now(); return s.run("c", () => at); } });'
    ),
  ],
  [
    "a clock in Effect code",
    "no-clock-or-random",
    `export const flow = defineWorkflow({ slug: "a" }, (input, step) => Effect.gen(function* () { return Date.now(); }));`,
  ],
  ...[
    'run("a", () => 1)',
    'sleep("a", "1d")',
    'sleepUntil("a", input.at)',
    'waitForEvent("a", event)',
    'invoke("a", job, input)',
    'all("a", {})',
    'race("a", {})',
    'select("a", {})',
    'patched("a")',
  ].map(
    (call) =>
      [
        `step.${call} as a statement`,
        "await-step",
        workflow(`step.${call};`),
      ] as const
  ),
  [
    "a step nobody awaits in a branch",
    "await-step",
    workflow(
      'await step.all("a", { b: async (s) => { s.sleep("c", "1d"); } });'
    ),
  ],
  [
    "a step nobody yields in Effect code",
    "await-step",
    `export const flow = defineWorkflow({ slug: "a" }, (input, step) => Effect.gen(function* () { step.sleep("b", "1d"); }));`,
  ],
];

export const right: readonly (readonly [string, string])[] = [
  ["a clock outside of a workflow", "export const now = Date.now();"],
  [
    "a clock in the module of a workflow",
    `const started = Date.now();\n${workflow("return input;")}`,
  ],
  [
    "a clock in a job",
    'export const job = defineJob({ slug: "a" }, async () => Date.now());',
  ],
  [
    "a date made of a value",
    workflow("return new Date(input.at).toISOString();"),
  ],
  [
    "a clock in a step",
    workflow('return await step.run("a", () => Date.now());'),
  ],
  [
    "a clock deep in a step with a policy",
    workflow(
      'return await step.run("a", async () => { const ids = input.map(() => crypto.randomUUID()); return ids; }, { retry: { maxAttempts: 2 } });'
    ),
  ],
  [
    "a clock in a cleanup",
    workflow('await step.defer("a", () => save(new Date()));'),
  ],
  [
    "a clock in a step of a branch",
    workflow(
      'await step.all("a", { b: (s) => s.run("c", () => Math.random()) });'
    ),
  ],
  [
    "a helper that a step calls",
    workflow(
      'const now = () => Date.now();\nfunction id() { return crypto.randomUUID(); }\nreturn await step.run("a", () => [now(), id()]);'
    ),
  ],
  ["another random", workflow("return input.random() + clock.now();")],
  [
    "steps that are awaited, returned or let go on purpose",
    workflow(
      'await step.run("a", () => 1);\nconst b = await step.sleep("b", "1d");\nvoid step.run("c", () => b);\nstep.defer("d", () => 1);\nreturn step.run("e", () => 1);'
    ),
  ],
  ["a call of something else", workflow('queue.run("a"); input.all();')],
  ["a step outside of a workflow", 'step.run("a", () => 1);'],
  [
    "a step that Effect code yields",
    `export const flow = defineWorkflow({ slug: "a" }, (input, step) => Effect.gen(function* () { yield* step.sleep("b", "1d"); }));`,
  ],
];
