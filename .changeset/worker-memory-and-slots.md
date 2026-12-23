---
"@strait/ts": patch
---

The worker holds up better over days.

- A worker forgets a result one minute after it sent it. Before, it kept every input and result until its connection ended, so its memory grew.
- A call that ran out of time keeps its slot until its code returns, as a canceled call does. Before, a job that ignored `ctx.signal` could run next to more calls than `slots`.
- A connection that died without a word is noticed within about 30 seconds, and the worker connects again.
