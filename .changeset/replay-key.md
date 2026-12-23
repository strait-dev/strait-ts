---
"@strait/ts": patch
---

`run.replay()`, `client.runs.replay` and `client.bundles.apply` send an idempotency key, and are sent again with the same key after a `503` or a network error. One call never starts two runs. `triggerMany` sends smaller requests to a server that takes fewer than 500 items.
