---
"@strait/ts": patch
---

Docs: when two waits of `step.select` are met at once, the one written first wins over `serve()`, and the label that
sorts first wins on a worker. `docs/workflows.md` and the TSDoc of `step.select` say so.
