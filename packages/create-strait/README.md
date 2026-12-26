# create-strait

Makes a new [Strait](https://strait.dev) project on `@strait/ts` 0.8.

```bash
npm create strait@latest my-app -- --template worker
pnpm create strait@latest my-app --template worker
bunx create-strait@latest my-app --template worker
```

Without a name or a template it asks. In CI, or when a coding agent runs it, nobody can answer: then it stops and says
what to give.

| Template           | What you get                               | Runs on                     |
| ------------------ | ------------------------------------------ | --------------------------- |
| `worker`           | A long-lived process, without a public URL | Node 22.18 or later, Bun    |
| `serve-hono`       | A Hono app with an HTTP handler            | Node 22.18 or later, Bun    |
| `serve-bun`        | A `Bun.serve` app with an HTTP handler     | Bun                         |
| `serve-vercel`     | A Next.js App Router app                   | Vercel, Node 22.18 or later |
| `serve-cloudflare` | A Worker with Wrangler                     | Cloudflare Workers          |

Each project has a job with its settings in `src/jobs.ts`, a test that needs no server, a script that registers the app
with Strait, a `README.md` with the deploy steps, and an `AGENTS.md` for coding agents. Its commands are those of the
package manager that made it. A project made with Bun also runs on Bun. `serve-cloudflare` needs Node 22.19 or later on
your machine, for Wrangler.

Strait is self-hosted, so set `STRAIT_API_URL` in each project to the URL of your server, such as
`http://localhost:8080` for a local one. To run one on your machine, see the
[CLI overview](https://docs.strait.dev/cli/overview).

| Option             | What it does                |
| ------------------ | --------------------------- |
| `-t`, `--template` | The template to start from. |
| `-v`, `--version`  | Prints the version.         |
| `-h`, `--help`     | Prints the options.         |

The project goes in a new or empty folder with the name of the project. A folder with files in it is left as it is.
