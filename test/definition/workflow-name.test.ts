/** The `name` of a workflow: a text for people, next to the slug that Strait knows it by. */
import { describe, expect, test } from "bun:test";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import { defineWorkflow } from "../../src/index";
import { definitionsDocument } from "../../src/register/definitions";

const flavors: readonly (readonly [string, (options: never) => unknown])[] = [
  ["Promise", (options) => defineWorkflow(options, async () => null)],
  ["Effect", (options) => defineEffectWorkflow(options, () => null as never)],
];

describe("the name of a workflow", () => {
  test("goes with the registration, and one without a name is registered as before", () => {
    const named = defineWorkflow(
      { slug: "checkout", name: "Checkout" },
      async () => null
    );
    const plain = defineWorkflow({ slug: "plain" }, async () => null);
    expect(
      definitionsDocument({ workflows: [named, plain] }).workflows
    ).toEqual([{ slug: "checkout", name: "Checkout" }, { slug: "plain" }]);
  });

  for (const [flavor, define] of flavors) {
    test(`${flavor}: the options of 0.7, with only a name, say what to write`, () => {
      expect(() => define({ name: "checkout" } as never)).toThrow(
        'write slug: "checkout"'
      );
    });
  }
});
