---
"@strait/ts": patch
---

Fixes from the first full tests with the Strait v2 server.

- `run.messages()` and `client.subscribe` end when the run ends. They read a field that the server does not send, so a loop over them saw no status and waited for ever. The last message has the output, as before. A status change that the server sends twice is given once.
- A call whose idempotency key is still being processed waits for that request and gets its answer. It failed with `conflict` when a slow request was sent again.
- `register` uses `STRAIT_SIGNING_SECRET` when you pass no `signingSecret`, as `serve()` and the worker do. Before, Strait made a secret for the new jobs of a worker that the worker did not know, so it refused each run.
- New option `allowHttp`, and `STRAIT_ALLOW_HTTP=true`, for a self-hosted Strait on plain `http://` in a private network. It stays refused without them.
- `client.paginate(client.runs.list, { query: { status: "failed" } })` compiles: it took no filter but `cursor`.
