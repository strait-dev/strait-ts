---
"@strait/ts": patch
"create-strait": patch
---

Stricter limits and fewer secrets in files and answers.

- `serve()` and its adapters stop keeping a body when it passes the size of a call, also when the caller gives no length.
- A blank signing secret counts as none: `serve()` does not start with it, and `verifyRequest` refuses.
- A field with the name `__proto__` in a value of a step, an input or an event stays a field.
- `createRecordingFetch` writes the API key, cookies, run tokens and signing secrets as `[secret]`.
- The message of an error that a job throws reaches Strait without the secrets the SDK knows.
- `createClient({ apiKey })` throws in a Web Worker of a page too.
- `npm run dev` of the Bun and Hono templates listens on this machine only.
