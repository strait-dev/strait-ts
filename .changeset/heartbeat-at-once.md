---
"@strait/ts": patch
---

A worker tells Strait at once when a call that was canceled or ran out of time keeps its slot, when that slot is free again, and after a reconnect. It waited for the next heartbeat, up to 10 seconds, and Strait could send it calls that had to wait.
