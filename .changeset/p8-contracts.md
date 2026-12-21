---
"@strait/ts": patch
---

The server contracts (v2 OpenAPI, worker proto, workflow and worker protocol files, protocol test data, signing vectors and
the `strait.json` schema) are pinned in `contracts/` to one strait commit, with `bun run check:contracts` as the drift
check. `proto/.proto-sync.json` and `check:proto` are gone.
