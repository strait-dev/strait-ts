This project uses Strait for background jobs, through the `@strait/ts` package (already installed). Read its docs in node_modules/@strait/ts before you start.

Add a job with the slug `send-welcome-email`. Its input is `{ userId: string, email: string }`, checked with Effect Schema. It returns `{ sent: true, email }`. When the email has no `@`, it fails with a declared error of type `invalid_email` that Strait must not retry.

- Export the job as `sendWelcomeEmail` from `src/jobs.ts`.
- Export the HTTP handler that serves it as the default export of `src/server.ts` (a Bun server: `export default { fetch }`).
- Add a test in `test/jobs.test.ts` and make sure `bun test` and `bunx tsc --noEmit -p .` pass.
