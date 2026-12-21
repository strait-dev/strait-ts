This is a Next.js App Router project (the `app/` directory). It uses Strait through `@strait/ts` (already installed). Read its docs in node_modules/@strait/ts before you start. Do not install Next.js; type the route with the standard Web `Request` and `Response`.

Add a job `resize-image` with input `{ url: string, width: number }` that returns `{ url, width }`, exported as `resizeImage` from `src/jobs.ts`. Serve it from the route `app/api/strait/route.ts`, the way the SDK's docs say to for Next.js, so that Strait can call it. It must check Strait's signature with the secret in `STRAIT_SIGNING_SECRET`.

Make sure `bunx tsc --noEmit -p .` passes.
