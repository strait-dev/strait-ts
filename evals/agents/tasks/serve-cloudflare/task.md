This project is a Cloudflare Worker. It uses Strait through `@strait/ts` (already installed). Read its docs in node_modules/@strait/ts before you start. Do not install wrangler or workers-types.

Add a job `sync-contact` with input `{ contactId: string }` that returns `{ synced: contactId }`, exported as `syncContact` from `src/jobs.ts`. Make `src/index.ts` default-export a Worker that serves it, reading the signing secret from the Worker's `STRAIT_SIGNING_SECRET` binding (not from `process.env`).

Make sure `bunx tsc --noEmit -p .` passes.
