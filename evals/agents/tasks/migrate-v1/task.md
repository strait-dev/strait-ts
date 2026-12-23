This project was written for `@strait/ts` 0.6, which talks to a v1 Strait server. The server is now v2, and `@strait/ts` 0.8 is installed. Read the migration guides and docs in node_modules/@strait/ts, then move the whole project to 0.8.

Keep every job's slug, input and output the same. Keep the exports of `src/jobs.ts` and `src/server.ts` with the same names. Delete anything 0.8 no longer needs.

Make sure `bun test` and `bunx tsc --noEmit -p .` pass.
