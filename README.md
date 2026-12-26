<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/strait-dev/strait-ts/main/.github/readme-banner-dark.png">
    <img src="https://raw.githubusercontent.com/strait-dev/strait-ts/main/.github/readme-banner-light.png" alt="Strait: durable workflows for AI agents and humans" width="100%">
  </picture>
</h1>

<p align="center">
  <a href="https://docs.strait.dev/sdks/typescript">Docs</a> ·
  <a href="https://docs.strait.dev/quickstart">Quickstart</a> ·
  <a href="https://github.com/strait-dev/strait-ts/tree/main/examples">Examples</a> ·
  <a href="https://github.com/strait-dev/strait">Strait server</a> ·
  <a href="https://github.com/strait-dev/strait/discussions">Discussions</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@strait/ts"><img src="https://img.shields.io/npm/v/@strait/ts?label=%40strait%2Fts&color=FE5722" alt="@strait/ts on npm" /></a>
  <a href="https://www.npmjs.com/package/@strait/ts"><img src="https://img.shields.io/node/v/@strait/ts" alt="Node version" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" /></a>
</p>

`@strait/ts` is the TypeScript SDK of [Strait](https://github.com/strait-dev/strait), an open source durable execution
engine that you host yourself. Strait saves each step of your workflows as it runs, so a run continues where it stopped
after a crash, a restart or a deploy.

With the SDK you write workflows and jobs as typed functions, run them in your own app, test them without a server, and
start them from your code or from a React page.

```ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";

export const verified = defineEvent("user.{userId}.verified", z.object({ at: z.string() }));

export const onboard = defineWorkflow(
  { slug: "onboard", input: z.object({ userId: z.string() }) },
  async ({ userId }, step) => {
    const account = await step.run("create-account", () => ({ id: `acc_${userId}` }));
    const answer = await step.waitForEvent("verified", verified({ userId }), { timeout: "3d" });
    if (answer === null) {
      await step.run("send-reminder", () => ({ sent: userId }));
    }
    return { account: account.id, verified: answer !== null };
  }
);
```

The run can wait three days with no process held open. When the event comes, Strait calls the code again: the saved
`create-account` gives its result without running, and the code goes on from there.

## Quickstart

You need Docker and Node.js 22 or later. You do not need an account or a key.

1. Install the [Strait CLI](https://docs.strait.dev/cli/overview).

   ```bash
   brew trust strait-dev/tap
   brew install strait-dev/tap/strait
   ```

2. Create a project with one workflow, `hello`, and its test.

   ```bash
   strait init ./hello-app --host express
   cd hello-app
   npm install
   ```

3. Start Strait and your app.

   ```bash
   strait dev
   ```

4. In a second terminal, run the workflow and wait for its result.

   ```bash
   strait trigger hello --input '{"name":"Ada"}' --wait
   ```

You already have a Strait server? `npm create strait@latest` makes a project for a worker, Hono, Bun, Next.js or
Cloudflare. To add the SDK to an app you have, install it with a schema library:

```bash
npm install @strait/ts zod     # or: pnpm add, bun add
```

The package is ESM only. It runs on Node.js 22 or later, Bun, Deno, Cloudflare Workers, Vercel and Netlify, and needs
Strait 2.0 or later.

## Run it in your app

Strait never runs your code. It calls your app over HTTPS, or sends runs to a worker that connects to it.

| | `serve()` | `createWorker()` |
|---|---|---|
| What it is | A route of your app | A process that stays up |
| Use it on | Next.js, Hono, Express, Fastify, SvelteKit, Bun, Deno, Cloudflare, Lambda, Netlify | A container, a virtual machine, Kubernetes |
| Needs a public URL | Yes, one that Strait can reach | No |
| Guide | [docs/serve.md](docs/serve.md) | [docs/worker.md](docs/worker.md) |

```ts
// app/api/strait/route.ts in Next.js. It reads STRAIT_SIGNING_SECRET.
import { serve } from "@strait/ts/serve";
import { app } from "./app"; // defineApp({ jobs, workflows, events })

export const POST = serve({ jobs: app.jobs, workflows: app.workflows });
```

After each deploy, [`register`](docs/register.md) tells Strait which jobs, workflows and schedules the app has.
`strait dev` does it for you on your machine.

## Test it without a server

`testWorkflow` runs the real workflow in memory. You move the clock and send the events:

```ts
import { expect, test } from "bun:test"; // or "vitest"
import { testWorkflow } from "@strait/ts/testing";
import { onboardUser } from "./workflows";

test("a user who never verifies gets a reminder", async () => {
  const run = testWorkflow(onboardUser, { userId: "u_1", email: "ada@example.com" });
  expect(await run.drive()).toMatchObject({ status: "waiting" });
});
```

## Start runs from your code

```ts
import { createClient } from "@strait/ts";
import { summarize } from "./jobs";

const strait = createClient(); // reads STRAIT_API_URL and STRAIT_API_KEY
const run = await strait.trigger(summarize, { text: "a long article" });
const { summary } = await run.output(); // typed by the job
```

Always set `STRAIT_API_URL` to your own server, such as `http://localhost:8080`. The client also has a typed method for
every operation of the REST API, such as `strait.runs.list()`.

## Good to know

- **Code outside a step runs again on every call.** Put side effects, the clock and random values inside `step.run`. The
  [lint rules](docs/lint.md) for ESLint and Biome find mistakes.
- **A step runs at least once.** The one that was running during a crash can run again; a saved one does not. Give calls
  that must not repeat an idempotency key.
- **A deploy can meet open runs.** [`checkDeploy`](docs/check-deploy.md) names the runs that new code would break.
- **An error says its fix** and links to its page on [docs.strait.dev/errors](https://docs.strait.dev/errors).

## Documentation

| You want to | Read |
|---|---|
| Write workflows | [docs/workflows.md](docs/workflows.md) |
| Write jobs and pipelines | [docs/authoring.md](docs/authoring.md) |
| Set retries, limits and schedules | [docs/register.md](docs/register.md) |
| Trigger and follow runs, set client options | [docs/client.md](docs/client.md) |
| Build an AI agent that calls tools and waits for a person | [docs/agents.md](docs/agents.md) |
| Start and show runs in a React page | [docs/react.md](docs/react.md), with [`@strait/react`](packages/react) |
| Test | [docs/testing.md](docs/testing.md) |
| Use Effect | [docs/effect.md](docs/effect.md): the same names from `@strait/ts/effect` |
| Move from an earlier version | [0.7 to 0.8](docs/migrate-0.8.md), [0.6 to 0.7](docs/migrate-0.7.md) |
| Host Strait | [Self-hosting](https://docs.strait.dev/guides/self-hosting) |

**Coding agents:** [AGENTS.md](AGENTS.md) has the rules and an example of each task. It ships in the package, and
`npx skills add strait-dev/strait-ts` installs a skill that finds it.

## Packages

| Package | What it is |
|---|---|
| [`@strait/ts`](https://www.npmjs.com/package/@strait/ts) | The SDK |
| [`@strait/react`](packages/react) | Hooks that start and follow runs from a page |
| [`create-strait`](packages/create-strait) | Makes a new project from a template |

## Contributing and support

[CONTRIBUTING.md](CONTRIBUTING.md) says how to change the SDK. Ask questions in
[Discussions](https://github.com/strait-dev/strait/discussions), and report bugs in
[Issues](https://github.com/strait-dev/strait-ts/issues). Report a vulnerability in private to
[security@strait.dev](mailto:security@strait.dev).

## License

[MIT](LICENSE)
