---
"@strait/ts": patch
---

A worker counts the handler of a `defineJob` job until it returns. After a cancel or a timeout its slot was free at once, so code that did not follow `ctx.signal` could run next to more calls than `slots`. A job written as `{ slug, run }`, a tool and `step.run` already kept their slot.
