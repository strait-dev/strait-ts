---
"@strait/ts": patch
---

A canceled call on a worker keeps its slot until its code returns, so a handler or a step that does not follow its
signal no longer runs next to more calls than `slots`. Code that never returns holds the slot until the process ends:
follow `ctx.signal`. A step whose function had not started when the cancel came does not start.
