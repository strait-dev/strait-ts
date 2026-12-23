# Lint rules for workflows

Strait runs the code of a workflow again on each call, so a clock or a random value outside of a step can send a run
another way, and a step that nobody awaits fails the run. Two rules find these mistakes while you write:

| Rule | It reports |
| -- | -- |
| Clock and random values | `Date.now()`, `new Date()`, `performance.now()`, `Math.random()`, `crypto.randomUUID()` and `crypto.getRandomValues()` in the code of `defineWorkflow`, outside of `step.run` and `step.defer` |
| A step nobody awaits | `step.run(...)`, or another step, as a statement of its own |

They ship in `@strait/ts`. There is no other package to install.

## ESLint

ESLint 9 or 10, with a flat configuration. The rules need no type information.

```js
// eslint.config.js
import { defineConfig } from "eslint/config";
import strait from "@strait/ts/eslint";
import tseslint from "typescript-eslint";

export default defineConfig({
  files: ["src/**/*.ts"],
  extends: [tseslint.configs.base, strait.configs.workflows],
});
```

The rules are `strait/no-clock-or-random` and `strait/await-step`.

## Biome

Biome 2.6 or later:

```json
{
  "plugins": ["@strait/ts/presets/workflows"]
}
```

One rule alone is `@strait/ts/workflow-clock-random` or `@strait/ts/workflow-await-step`. Silence one place with
`// biome-ignore lint/plugin/workflow-clock-random: the reason`.

An older Biome 2 takes the files: `"plugins": ["./node_modules/@strait/ts/lint/workflow-clock-random.grit"]`.

## What they do not find

They report only what they are sure of:

- They read the function written inside `defineWorkflow(...)`. A function that you define elsewhere and pass by its name
  is not read, nor is the code of a function that the workflow calls.
- A helper defined in the workflow, such as `const now = () => Date.now()`, is left alone, because a step may call it.
- A step whose promise goes into a variable that nobody awaits is not found, and `void step.run(...)` is let through.
- In Biome, the rule for steps goes by the names `step`, `s` and `branch`. ESLint takes the name that your function gives.

Every one of these mistakes that is left ends the run with an error that names the step. For promises in all of your code
there is `@typescript-eslint/no-floating-promises`, which needs type information. The one of Biome, `noFloatingPromises`, is
still in its nursery group.
