---
"@strait/ts": minor
---

A faster import, lint rules for workflows, and a skill for coding agents.

- **`import "@strait/ts"` loads about a third faster on Node**: it loads each module of Effect that it uses, and no longer all of them. The same holds for `/testing`, `/serve` and `/effect`; `/worker` gains about a quarter. `bun run bench/import-time.ts` in the repository measures it.
- **Lint rules for workflow code**, for ESLint and for Biome. One finds a clock or a random value outside `step.run`, the other a step that nobody awaits. ESLint: `import strait from "@strait/ts/eslint"` and add `strait.configs.workflows`. Biome 2.6 or later: `"plugins": ["@strait/ts/presets/workflows"]`. See `docs/lint.md`.
- **A skill for coding agents**: `npx skills add strait-dev/strait-ts`. It sends the agent to the `AGENTS.md` of the installed version, so it never goes out of date.
- `AGENTS.md` is shorter, and its examples run with npm, pnpm and Bun. `llms.txt` is now only the index of the guides.
- `docs/migrate-0.8.md` is a list of steps in the order to do them, tried on an app that used 0.7.2.
