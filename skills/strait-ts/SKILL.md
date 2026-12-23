---
name: strait-ts
description: Write, test, register and debug background jobs, durable workflows, workers and typed triggers with @strait/ts, the TypeScript SDK of Strait. Use when a project has @strait/ts or @strait/react in its package.json, when the user mentions Strait, or when code uses defineJob, defineWorkflow, step.run, serve, createWorker or createClient from @strait/ts.
license: MIT
---

# Strait for TypeScript

The guide ships inside the package, so it always fits the installed version. This file only says where it is. Do not write
Strait code from memory: names changed between versions.

1. Find the package: `node_modules/@strait/ts/`, from the directory of the `package.json` that depends on it. In a
   monorepo that is the workspace of the app. If it is not installed, add `@strait/ts` with the package manager of the
   project: the lock file says which.
2. Read `node_modules/@strait/ts/AGENTS.md`, whole. It has the rules, an example of each task, and what to do for each
   error.
3. For more, open the one guide it names in `node_modules/@strait/ts/docs/`.
4. To move a project from an older version, follow `node_modules/@strait/ts/docs/migrate-0.8.md` from top to bottom.
