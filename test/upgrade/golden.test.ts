/**
 * Values that 0.8.0 must give exactly as 0.7.2 gave them: the code version of a fixed set of definitions, the
 * describe answer and the step keys. `fixtures/golden-0.7.2.json` was recorded from the published 0.7.2.
 *
 * When may a value change?
 *
 * - A step key: never. A saved step is found by its key, so another key runs a step a second time in every run in
 *   flight (it charges the card twice), and the server and the other SDKs compute the same keys.
 * - A code version: only with a decision of the founder. A customer who sets no code version gets this hash. If it
 *   changes while their code does not, every run in flight belongs to a version that nobody serves any more when they
 *   upgrade: Strait moves it on or holds it, as `versionGonePolicy` says. So a new setting (retry, concurrency, a
 *   schedule) may enter the document only when the code sets it, and must be left out when it does not.
 * - A describe answer: a new field may be added when the server of the pinned contract takes it, since `strait sync`
 *   sends the answer on to registration. A field here may not go away, get another name or another value.
 * - A new version of Effect, Zod, Valibot or ArkType may write another JSON Schema for the same schema. Then the test
 *   that runs 0.7.2 itself fails too: both read the installed library. That change comes from the library and hits the
 *   customer when they upgrade it, with any version of the SDK. Record again and say so in the pull request.
 */
import { describe, expect, test } from "bun:test";
import { resolveCodeVersion } from "../../src/node/index";
import { serve } from "../../src/serve/index";
import { testWorkflow } from "../../src/testing/index";
import { definitions, stepKeys } from "./definitions";
import golden from "./fixtures/golden-0.7.2.json";
import { goldenOf } from "./golden";
import { recordGolden } from "./record";

const now = await goldenOf({
  definitions,
  stepKeys,
  resolveCodeVersion,
  secretOption: "signingSecret",
  serve,
  testWorkflow,
});

test("the golden values are those of the published 0.7.2", async () => {
  expect(JSON.parse(JSON.stringify(await recordGolden()))).toEqual(golden);
});

describe("C8: golden values of 0.7.2 on this repo", () => {
  test("every golden value has its definition here", () => {
    expect(Object.keys(now.code_versions)).toEqual(
      Object.keys(golden.code_versions)
    );
    expect(Object.keys(now.step_keys)).toEqual(Object.keys(golden.step_keys));
  });

  for (const [name, version] of Object.entries(golden.code_versions)) {
    test(`the code version of ${name}`, () => {
      expect(now.code_versions[name]).toBe(version);
    });
  }

  for (const [name, answer] of Object.entries(golden.describe)) {
    test(`the describe answer of ${name}`, () => {
      expect(now.describe[name]).toEqual(answer);
    });
  }

  for (const [where, key] of Object.entries(golden.step_keys)) {
    test(`the step key of ${where}`, () => {
      expect(now.step_keys[where]).toBe(key);
    });
  }

  test("the code version does not depend on the order of the definitions", async () => {
    const { jobs, workflows } = definitions["all of them, in another order"];
    expect(
      await resolveCodeVersion({
        jobs: [...jobs].reverse(),
        workflows: [...workflows].reverse(),
        env: {},
      })
    ).toBe(golden.code_versions["all of them, in another order"]);
  });
});
