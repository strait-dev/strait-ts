---
"@strait/ts": minor
---

`serve()` and the verifier for strait v2 job calls.

- `serve({ jobs, secret?, apiUrl? })` from `@strait/ts/serve` is a Web
  `(Request) => Promise<Response>` handler. It replaces
  `createServeHandler`. Next.js, Vercel Edge, Netlify, Bun, Deno and Hono
  mount it directly, so `@strait/ts/serve/{vercel,netlify,hono,bun}` are
  removed.
- Signatures follow v2: `X-Strait-Signature: v1=<hex>` over
  `timestamp.run_id.body`, 300 seconds either way, one secret or a list,
  WebCrypto only. `verifyRequest(request, secret)` checks a request
  outside `serve()`.
- Jobs route by `?strait_job=<slug>` in the endpoint URL, then `X-Job-Id`.
- Large output is uploaded as a value ref; declared errors answer as
  `application/vnd.strait.error+json`.
- New `@strait/ts/serve/next-pages`; the Fastify adapter is now
  `toFastifyPlugin`.
