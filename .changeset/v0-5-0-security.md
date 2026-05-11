---
"@strait/ts": major
---

0.5.0 — security hardening release.

Closes 33 findings from a deep security review of `@strait/ts` across
auth & signing, input validation, secrets & credentials, SSRF & URL
handling, prototype pollution, supply chain, and worker/gRPC
transport. Highlights:

- The serve handler now treats `signingSecret` as required: it is
  typed `string | false` and throws at construction when missing or
  empty. Set `false` only for explicit local-dev opt-out.
- Schema-validated job payloads are now actually used in the handler
  (the parser result was previously discarded).
- Every serve adapter now enforces a configurable body-size cap
  (`maxBodyBytes`, default 1 MiB) and returns `413` on overflow.
- Public client surface: `client.config.authToken` is removed.
  Use `client.getAuthHeaders()`. React SSE hooks were updated.
- `baseUrl`, `notifyUrl`, `eventNotifyUrl`, `endpointUrl`,
  `webhookUrl`, and `fallbackEndpointUrl` are now scheme-restricted
  to `https://` (with `http://localhost` and `http://127.0.0.1`
  permitted for local dev).
- The worker plane now verifies the gRPC `TaskAssignment` HMAC against
  the new `taskSigningSecret` option and applies the same 5-minute
  replay window as the HTTP serve path. Run-token JWTs are
  format-checked and the embedded `run_id` claim must match
  `assignment.runId` before dispatch.
- `redactHeaders` denylist extended to include `cookie`, `set-cookie`,
  `x-api-key`, `x-run-token`, `x-strait-signature`. Response headers
  are now redacted in debug logs.
- `DecodeError.toJSON()` omits the raw `body` and `cause` to keep raw
  upstream payloads out of HTTP 500 bodies and OTel spans.
- `STRAIT_AUTH_TYPE` is validated against an allowlist.
- Build hygiene: `sourcemap: false` for production, `src/` removed
  from the published tarball, `effect`/`xstate`/`@standard-schema/spec`
  pinned, `yaml` and `@effect/platform*` moved to `devDependencies`.

### Breaking changes — migrating from 0.4.x

1. **`signingSecret` is required.** Type is now `string | false`.
   Replace `signingSecret: process.env.STRAIT_SIGNING_SECRET ?? ""`
   with an explicit env-var assert:

   ```ts
   const STRAIT_SIGNING_SECRET = process.env.STRAIT_SIGNING_SECRET;
   if (!STRAIT_SIGNING_SECRET) {
     throw new Error("STRAIT_SIGNING_SECRET env var is required");
   }
   toBunHandler({ signingSecret: STRAIT_SIGNING_SECRET, ... });
   ```

   Pass `signingSecret: false` only when you intentionally want to
   skip signature verification (local dev).

2. **`client.config.authToken` removed.** Use
   `client.getAuthHeaders()` and pass the returned headers to your
   own `fetch` if needed. The React SSE hooks were updated; if you
   read `config.authToken` directly anywhere, migrate.

3. **`baseUrl` schema-restricted to `https://`** (with `http://`
   localhost still permitted). Existing integrations against
   `https://api.strait.dev` keep working; any `http://` non-localhost
   `baseUrl` will throw at client construction.

4. **`notifyUrl` / `eventNotifyUrl` / `endpointUrl` / `webhookUrl` /
   `fallbackEndpointUrl` validated as `https://`** at job/workflow
   registration and at `ctx.notify()` time. Update any internal
   `http://` URLs to `https://` or to a localhost variant.

5. **Worker: `taskSigningSecret` option.** `createWorker(...)` now
   accepts `taskSigningSecret`. When unset, a startup warning is
   logged and HMAC verification is skipped (preserves 0.4.x behavior
   while you roll out signing). When set, all `task_assignment`
   messages must carry a valid HMAC over
   `${hmacTimestamp}.${payloadJson}` or they are rejected with
   `task_result{status:"failed", error:"signature_invalid"}`.

6. **Default request body cap of 1 MiB per webhook.** Tune via
   `ServeHandlerOptions.maxBodyBytes` if you have legitimately large
   payloads.

7. **Supply chain.** If you imported `@effect/platform`,
   `@effect/platform-node`, or `yaml` *through* `@strait/ts`'s
   `dependencies`, declare them in your own `dependencies` now —
   they moved to `devDependencies` here because nothing in `src/`
   imports them.
