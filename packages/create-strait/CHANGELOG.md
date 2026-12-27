# create-strait

## 0.2.1

### Patch changes

- `.env.example` has `STRAIT_API_URL`, set to a local server. `@strait/ts` 0.8.3 does not start without it.
- The worker template connects to a local gateway, `localhost:50051`. It named a hosted one that does not exist.
- The READMEs and `AGENTS.md` of the templates describe Strait as it is today: open source and self-hosted.

## 0.2.0

### Minor changes

New projects start on `@strait/ts` 0.8, and go from nothing to a passing test and an answer without a secret.

- **It works on Node.** Started with npm or pnpm on a Node without `import.meta.main`, such as 22.12, the command ended without doing anything.
- **`--help`, `--version` and `--template <name>`.** An unknown template or option is an error that says the fix. Without a terminal, in CI or for a coding agent, it asks nothing and says what to give.
- **The commands it prints, and those in `README.md` and `AGENTS.md`, are those of the package manager that ran it**: npm, pnpm or Bun.
- **The templates run on Node 22.18 or later as they are.** A project made with Bun runs on Bun, and `serve-bun` always does.
- **Each template has a test, and each handler has `npm run call`**, which calls a job of the local server the way Strait does. `npm run dev` needs no secret; production does.
- The settings of a job are in its code, and `npm run register` sends them to Strait, now for the worker too.
- A Worker gets the name of the project. Before, every project of the Cloudflare template had the same name and would replace the one before it.
- `npm run dev` of the Bun and Hono templates listens on this machine only.
